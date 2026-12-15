// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title BlindDig - a confidential treasure-hunt race
/// @notice A treasure is hidden on a 16x16 grid with FHE randomness. Nobody, including the deployer,
///         can read it. Players dig at encrypted coordinates and get an encrypted hint that only they
///         can decrypt: 0 = FOUND, 1 = HOT (distance <= 2), 2 = WARM (distance <= 5), 3 = COLD.
///         Distance is Manhattan distance. The first player to prove a hit (public decryption checked
///         against KMS signatures) takes the pot. The treasure of a finished round is then made
///         publicly decryptable so anyone can audit the round.
contract BlindDig is ZamaEthereumConfig {
    uint8 public constant GRID_SIZE = 16; // must be a power of 2 for FHE.randEuint8(upperBound)
    uint8 public constant HOT_MAX = 2;
    uint8 public constant WARM_MAX = 5;

    struct Dig {
        address player;
        uint64 round;
        bool claimed;
        bool finalized;
        euint8 x;
        euint8 y;
        euint8 hint;
        ebool hit;
    }

    uint256 public immutable digFee;
    uint64 public round;
    uint256 public pot;

    mapping(uint64 => euint8) private _treasureX;
    mapping(uint64 => euint8) private _treasureY;
    mapping(uint64 => address) public winnerOf;
    mapping(uint64 => uint256) public prizeOf;

    Dig[] private _digs;
    mapping(address => uint256[]) private _digsOf;

    event RoundStarted(uint64 indexed round);
    event Dug(uint256 indexed digId, address indexed player, uint64 indexed round);
    event ClaimRequested(uint256 indexed digId, address indexed player, bytes32 hitHandle);
    event ClaimRejected(uint256 indexed digId, address indexed player);
    event RoundWon(uint64 indexed round, uint256 indexed digId, address indexed winner, uint256 prize);

    error WrongFee(uint256 expected, uint256 sent);
    error NotYourDig();
    error StaleRound();
    error AlreadyClaimed();
    error NotClaimed();
    error AlreadyFinalized();
    error UnknownDig();
    error PayoutFailed();

    constructor(uint256 fee) {
        digFee = fee;
        _startRound();
    }

    // ------------------------------------------------------------------ gameplay

    /// @notice Dig at an encrypted (x, y). Coordinates are masked to the grid (0..15).
    function dig(externalEuint8 encX, externalEuint8 encY, bytes calldata inputProof) external payable returns (uint256 digId) {
        if (msg.value != digFee) revert WrongFee(digFee, msg.value);
        pot += msg.value;

        euint8 x = FHE.and(FHE.fromExternal(encX, inputProof), GRID_SIZE - 1);
        euint8 y = FHE.and(FHE.fromExternal(encY, inputProof), GRID_SIZE - 1);

        euint8 tx_ = _treasureX[round];
        euint8 ty = _treasureY[round];

        euint8 dx = FHE.select(FHE.ge(x, tx_), FHE.sub(x, tx_), FHE.sub(tx_, x));
        euint8 dy = FHE.select(FHE.ge(y, ty), FHE.sub(y, ty), FHE.sub(ty, y));
        euint8 dist = FHE.add(dx, dy); // max 30, fits in uint8

        ebool hit = FHE.eq(dist, 0);
        euint8 hint = FHE.select(
            hit,
            FHE.asEuint8(0),
            FHE.select(
                FHE.le(dist, HOT_MAX),
                FHE.asEuint8(1),
                FHE.select(FHE.le(dist, WARM_MAX), FHE.asEuint8(2), FHE.asEuint8(3))
            )
        );

        FHE.allowThis(x);
        FHE.allowThis(y);
        FHE.allowThis(hint);
        FHE.allowThis(hit);
        FHE.allow(x, msg.sender);
        FHE.allow(y, msg.sender);
        FHE.allow(hint, msg.sender);

        digId = _digs.length;
        _digs.push(Dig({player: msg.sender, round: round, claimed: false, finalized: false, x: x, y: y, hint: hint, hit: hit}));
        _digsOf[msg.sender].push(digId);
        emit Dug(digId, msg.sender, round);
    }

    /// @notice Ask for your dig's hit flag to be publicly decrypted. Reveals only hit / not-hit for that dig.
    function claim(uint256 digId) external {
        Dig storage d = _dig(digId);
        if (d.player != msg.sender) revert NotYourDig();
        if (d.round != round) revert StaleRound();
        if (d.claimed) revert AlreadyClaimed();
        d.claimed = true;
        FHE.makePubliclyDecryptable(d.hit);
        emit ClaimRequested(digId, msg.sender, FHE.toBytes32(d.hit));
    }

    /// @notice Submit the KMS-signed public decryption of a claimed dig's hit flag. Anyone may call.
    function finalize(uint256 digId, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof) external {
        Dig storage d = _dig(digId);
        if (!d.claimed) revert NotClaimed();
        if (d.finalized) revert AlreadyFinalized();

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = FHE.toBytes32(d.hit);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        bool isHit = abi.decode(abiEncodedCleartexts, (bool));

        d.finalized = true;
        if (!isHit || d.round != round) {
            emit ClaimRejected(digId, d.player);
            return;
        }

        uint64 wonRound = round;
        uint256 prize = pot;
        pot = 0;
        winnerOf[wonRound] = d.player;
        prizeOf[wonRound] = prize;

        // Open the finished round to public audit.
        FHE.makePubliclyDecryptable(_treasureX[wonRound]);
        FHE.makePubliclyDecryptable(_treasureY[wonRound]);
        emit RoundWon(wonRound, digId, d.player, prize);

        _startRound();

        (bool ok, ) = payable(d.player).call{value: prize}("");
        if (!ok) revert PayoutFailed();
    }

    // ------------------------------------------------------------------ views

    function digCount() external view returns (uint256) {
        return _digs.length;
    }

    function digsOf(address player) external view returns (uint256[] memory) {
        return _digsOf[player];
    }

    function getDig(uint256 digId)
        external
        view
        returns (address player, uint64 digRound, bool claimed, bool finalized, euint8 x, euint8 y, euint8 hint, ebool hit)
    {
        Dig storage d = _dig(digId);
        return (d.player, d.round, d.claimed, d.finalized, d.x, d.y, d.hint, d.hit);
    }

    /// @notice Treasure handles of a round. Only decryptable (publicly) once the round is won.
    function treasureOf(uint64 r) external view returns (euint8 x, euint8 y) {
        return (_treasureX[r], _treasureY[r]);
    }

    // ------------------------------------------------------------------ internal

    function _startRound() private {
        round += 1;
        euint8 x = FHE.randEuint8(GRID_SIZE);
        euint8 y = FHE.randEuint8(GRID_SIZE);
        FHE.allowThis(x);
        FHE.allowThis(y);
        _treasureX[round] = x;
        _treasureY[round] = y;
        emit RoundStarted(round);
    }

    function _dig(uint256 digId) private view returns (Dig storage) {
        if (digId >= _digs.length) revert UnknownDig();
        return _digs[digId];
    }
}
