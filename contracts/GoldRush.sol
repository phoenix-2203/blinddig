// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint32, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";

/// @title BlindDig: Gold Rush - push-your-luck mining on an encrypted field
/// @notice Each run gets its own 5x5 field drawn with FHE randomness before the first pick. Dynamite positions are
///         an encrypted bitmask that nobody can read: not the player, not the deployer, not a server (there is none).
///         Players pick tiles (up to 3 per transaction). Each tile's result is encrypted and readable only by the
///         player. The multiplier grows with every pick. Cashing out pays `stake x multiplier` in confidential GOLD
///         (ERC-7984) if no dynamite was hit, decided under encryption. When a run ends, the field is made publicly
///         decryptable so anyone can audit every tile.
contract GoldRush is ZamaEthereumConfig, ERC7984 {
    uint8 public constant TILES = 25;
    uint8 public constant MAX_PICKS_PER_TX = 3;
    uint32 private constant FIELD_MASK = (uint32(1) << TILES) - 1;
    uint64 public constant STAKE = 10_000_000; // 10 GOLD (6 decimals)
    uint64 public constant STARTER_GOLD = 100_000_000; // 100 GOLD
    uint64 public constant RTP_BPS = 9_700; // 97% return to player

    struct Run {
        address player;
        uint8 risk; // 1 Prospector (1/8 dynamite), 2 Miner (1/4), 3 Daredevil (1/2)
        uint8 picks;
        bool open;
        bool bragged;
        uint32 picked; // public bitmask of tiles already dug (positions are public, results are not)
        euint32 field; // encrypted dynamite bitmask
        ebool alive; // encrypted: paid stake and no dynamite hit so far
        euint64 payout; // encrypted, set at cash-out
    }

    Run[] private _runs;
    mapping(uint256 => mapping(uint8 => ebool)) private _tileSafe;
    mapping(address => uint256) public activeRunPlusOne; // 0 = none
    mapping(address => uint256[]) private _runsOf;
    mapping(address => bool) public claimedStarterGold;

    event RunStarted(uint256 indexed runId, address indexed player, uint8 risk);
    event TilesDug(uint256 indexed runId, address indexed player, uint8[] tiles, uint8 totalPicks);
    event RunEnded(uint256 indexed runId, address indexed player, uint8 picks, uint64 multiplierBps);
    event Bragged(uint256 indexed runId, address indexed player, bytes32 payoutHandle);

    error StarterGoldClaimed();
    error BadRisk();
    error RunAlreadyOpen();
    error NoOpenRun();
    error BadPickCount();
    error BadTile(uint8 tile);
    error NotYourRun();
    error RunStillOpen();
    error AlreadyBragged();
    error UnknownRun();

    constructor() ERC7984("BlindDig Gold", "GOLD", "") {}

    // ------------------------------------------------------------------ gold

    /// @notice One-time free starter purse of 100 confidential GOLD.
    function claimStarterGold() external {
        if (claimedStarterGold[msg.sender]) revert StarterGoldClaimed();
        claimedStarterGold[msg.sender] = true;
        _mint(msg.sender, FHE.asEuint64(STARTER_GOLD));
    }

    // ------------------------------------------------------------------ gameplay

    /// @notice Pay 10 GOLD and get a fresh encrypted field. If the balance is too low, the stake transfer moves 0
    ///         under encryption and the run is dead from the start (no plaintext balance check is possible).
    function startRun(uint8 risk) external returns (uint256 runId) {
        if (risk < 1 || risk > 3) revert BadRisk();
        if (activeRunPlusOne[msg.sender] != 0) revert RunAlreadyOpen();

        euint64 paid = _burn(msg.sender, FHE.asEuint64(STAKE));
        ebool alive = FHE.eq(paid, STAKE);

        // Each tile is dynamite with probability 1/2^(4-risk): AND of (4-risk) independent random masks.
        euint32 field = FHE.randEuint32();
        for (uint8 i = risk; i < 3; i++) field = FHE.and(field, FHE.randEuint32());
        field = FHE.and(field, FIELD_MASK);

        FHE.allowThis(field);
        FHE.allowThis(alive);

        runId = _runs.length;
        _runs.push(
            Run({
                player: msg.sender,
                risk: risk,
                picks: 0,
                open: true,
                bragged: false,
                picked: 0,
                field: field,
                alive: alive,
                payout: euint64.wrap(0)
            })
        );
        activeRunPlusOne[msg.sender] = runId + 1;
        _runsOf[msg.sender].push(runId);
        emit RunStarted(runId, msg.sender, risk);
    }

    /// @notice Dig 1 to 3 tiles. Each result is an encrypted bool only you can decrypt (true = gold, false = dynamite).
    function dig(uint8[] calldata tiles) external {
        uint256 runId = _activeRun(msg.sender);
        Run storage r = _runs[runId];
        uint256 n = tiles.length;
        if (n == 0 || n > MAX_PICKS_PER_TX) revert BadPickCount();

        ebool alive = r.alive;
        for (uint256 i = 0; i < n; i++) {
            uint8 t = tiles[i];
            if (t >= TILES || (r.picked >> t) & 1 == 1) revert BadTile(t);
            r.picked |= uint32(1) << t;

            ebool safe = FHE.eq(FHE.and(r.field, uint32(1) << t), uint32(0));
            alive = FHE.and(alive, safe);
            FHE.allowThis(safe);
            FHE.allow(safe, msg.sender);
            _tileSafe[runId][t] = safe;
        }
        r.alive = alive;
        r.picks += uint8(n);
        FHE.allowThis(alive);
        FHE.allow(alive, msg.sender);
        emit TilesDug(runId, msg.sender, tiles, r.picks);
    }

    /// @notice End the run. Pays STAKE x multiplier(picks) in confidential GOLD if still alive (else 0, under
    ///         encryption), then opens the field to public audit. Also used to close a run after hitting dynamite.
    function cashOut() external {
        uint256 runId = _activeRun(msg.sender);
        Run storage r = _runs[runId];
        r.open = false;
        activeRunPlusOne[msg.sender] = 0;

        uint64 mult = multiplierBps(r.risk, r.picks);
        uint64 win = uint64((uint256(STAKE) * mult) / 10_000);
        euint64 payout = FHE.select(r.alive, FHE.asEuint64(win), FHE.asEuint64(0));
        _mint(msg.sender, payout);
        FHE.allowThis(payout);
        FHE.allow(payout, msg.sender);
        r.payout = payout;

        FHE.makePubliclyDecryptable(r.field);
        emit RunEnded(runId, msg.sender, r.picks, mult);
    }

    /// @notice Opt-in: make one finished run's payout public for the Hall of Fame. Everything else stays private.
    function brag(uint256 runId) external {
        Run storage r = _run(runId);
        if (r.player != msg.sender) revert NotYourRun();
        if (r.open) revert RunStillOpen();
        if (r.bragged) revert AlreadyBragged();
        r.bragged = true;
        FHE.makePubliclyDecryptable(r.payout);
        emit Bragged(runId, msg.sender, FHE.toBytes32(r.payout));
    }

    // ------------------------------------------------------------------ views

    /// @notice Multiplier in basis points after `picks` safe tiles: 0.97 x (1 / (1 - p))^picks.
    function multiplierBps(uint8 risk, uint8 picks) public pure returns (uint64) {
        if (risk < 1 || risk > 3) revert BadRisk();
        if (picks == 0) return 10_000; // cashing out with no picks refunds the stake
        uint256 d = uint256(1) << (4 - risk); // 8, 4, 2
        uint256 m = RTP_BPS;
        for (uint8 i = 0; i < picks; i++) m = (m * d) / (d - 1);
        return uint64(m);
    }

    function runCount() external view returns (uint256) {
        return _runs.length;
    }

    function runsOf(address player) external view returns (uint256[] memory) {
        return _runsOf[player];
    }

    function getRun(
        uint256 runId
    )
        external
        view
        returns (
            address player,
            uint8 risk,
            uint8 picks,
            bool open,
            bool bragged,
            uint32 picked,
            euint32 field,
            ebool alive,
            euint64 payout
        )
    {
        Run storage r = _run(runId);
        return (r.player, r.risk, r.picks, r.open, r.bragged, r.picked, r.field, r.alive, r.payout);
    }

    function tileResult(uint256 runId, uint8 tile) external view returns (ebool) {
        return _tileSafe[runId][tile];
    }

    // ------------------------------------------------------------------ internal

    function _activeRun(address player) private view returns (uint256) {
        uint256 p1 = activeRunPlusOne[player];
        if (p1 == 0) revert NoOpenRun();
        return p1 - 1;
    }

    function _run(uint256 runId) private view returns (Run storage) {
        if (runId >= _runs.length) revert UnknownRun();
        return _runs[runId];
    }
}
