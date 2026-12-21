'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = __dirname;

// =========================================================================
// 1. 공용 맵 설계도 (서버 물리 판정 & 클라이언트 3D 렌더링 100% 일치!)
//    코스: z = 0m (출발 광장) -> z = 320m (산타 선물 배달 골인!)
//    폭: x = -14m ~ +14m (최대 8팀이 나란히 달릴 수 있는 광폭 폴가이즈 코스)
// =========================================================================
const TEAM_PALETTE = [
    { name: '레드 산타', color: '#e85d68', hex: 0xe85d68 },
    { name: '민트 루돌프', color: '#4cc99b', hex: 0x4cc99b },
    { name: '아이스 눈사람', color: '#69c5eb', hex: 0x69c5eb },
    { name: '골드 별요정', color: '#e7be62', hex: 0xe7be62 },
    { name: '바이올렛 엘프', color: '#b07cf7', hex: 0xb07cf7 },
    { name: '코랄 썰매단', color: '#ff8c42', hex: 0xff8c42 },
    { name: '로즈 캔디단', color: '#f472b6', hex: 0xf472b6 },
    { name: '라임 트리단', color: '#84cc16', hex: 0x84cc16 }
];

const SEAT_ROLES = ['P1', 'P2', 'P3', 'P4'];
const CTRL_KEYS = ['accel', 'left', 'right', 'reverse', 'jump', 'brake'];

function createDefaultMapConfig() {
    // 5개 구역 · 폴가이즈 8대 장애물 유형 풀코스 (0m -> 338m 결승선, 336~368m 외곽 차단 결승 광장)
    const segments = [
        // 1구역: 출발 광장 & 회전 캔디케인 바 (0 ~ 54m)
        { id: 'seg_start', zStart: -6, zEnd: 54, halfWidth: 14, y: 0, zone: 1, style: 'start' },
        // 2구역: 달려가는 사슴 & 왕복 선물 푸셔 벽 (54 ~ 124m)
        { id: 'seg_deer', zStart: 54, zEnd: 124, halfWidth: 12.5, y: 0, zone: 2, style: 'deer' },
        // 3구역: 솟아오르는 얼음 & 회전 리스 턴테이블 (124 ~ 194m)
        { id: 'seg_ice', zStart: 124, zEnd: 194, halfWidth: 12.0, y: 0, zone: 3, style: 'ice' },
        // 4구역: 끊어진 땅 점프대 & 흔들리는 거대 종 진자 (194 ~ 266m)
        { id: 'seg_gap_pre1', zStart: 194, zEnd: 210, halfWidth: 11.5, y: 0, zone: 4, style: 'gap' },
        // 1차 끊어진 땅 (210 ~ 216m): 중앙 좁은 캔디 다리(폭 4m) + 좌우 점프대
        { id: 'seg_gap1_bridge', zStart: 210, zEnd: 216, halfWidth: 2.0, y: 0, zone: 4, style: 'bridge' },
        { id: 'seg_gap_mid1', zStart: 216, zEnd: 232, halfWidth: 11.5, y: 0, zone: 4, style: 'gap' },
        // 2차 끊어진 땅 (232 ~ 237.6m): 점프 또는 점프대 필수
        { id: 'seg_gap_mid2', zStart: 237.6, zEnd: 252, halfWidth: 11.5, y: 0, zone: 4, style: 'gap' },
        // 3차 끊어진 땅 (252 ~ 257.8m): 좌·중·우 점프대
        { id: 'seg_gap_post3', zStart: 257.8, zEnd: 266, halfWidth: 11.5, y: 0, zone: 4, style: 'gap' },
        // 5구역: 쏟아지는 별 & 복합 파이널 질주 (266 ~ 336m)
        { id: 'seg_star', zStart: 266, zEnd: 336, halfWidth: 12.5, y: 0, zone: 5, style: 'star' },
        // 결승 광장 (336 ~ 368m): 좌·우·뒤 외곽이 울타리로 막힌 안전 도착 구역!
        { id: 'seg_finish', zStart: 336, zEnd: 368, halfWidth: 15.0, y: 0, zone: 5, style: 'finish' }
    ];

    const checkpoints = [
        { idx: 0, z: 6, label: '출발 광장', zone: 1 },
        { idx: 1, z: 56, label: '2구역 · 사슴과 선물 벽', zone: 2 },
        { idx: 2, z: 126, label: '3구역 · 얼음과 턴테이블', zone: 3 },
        { idx: 3, z: 196, label: '4구역 · 끊어진 땅과 종', zone: 4 },
        { idx: 4, z: 268, label: '5구역 · 별똥별 결승 질주', zone: 5 }
    ];

    // 워밍업 오너먼트 범퍼 기둥
    const pillars = [
        { x: -5.2, z: 22, radius: 1.25 },
        { x: 5.2,  z: 22, radius: 1.25 }
    ];

    // [장애물 1] 회전 캔디케인 스위퍼 바 (폴가이즈: Jump Club / Whirlygig)
    const sweepers = [
        { x: -5.4, z: 39, radius: 5.0, speed: 1.35, dir: 1, phase: 0.0, beamY: 0.95 },
        { x: 5.4,  z: 39, radius: 5.0, speed: 1.35, dir: -1, phase: 1.57, beamY: 0.95 },
        { x: 0.0,  z: 284, radius: 6.2, speed: 1.55, dir: 1, phase: 0.6, beamY: 0.95 }
    ];

    // [장애물 2] 달려가는 사슴 횡단 (폴가이즈: 횡단 돌진형)
    const deerLanes = [
        { z: 64, dir: 1, speed: 9.5, count: 2, span: 28, phase: 0.0 },
        { z: 80, dir: -1, speed: 11.0, count: 3, span: 30, phase: 1.4 },
        { z: 96, dir: 1, speed: 12.0, count: 3, span: 30, phase: 2.6 },
        { z: 112, dir: -1, speed: 12.2, count: 2, span: 28, phase: 0.9 },
        { z: 316, dir: 1, speed: 13.0, count: 3, span: 28, phase: 1.7 }
    ];

    // [장애물 3] 왕복 선물 푸셔 벽 (폴가이즈: Slime Climb / Hit Parade 푸셔)
    const pushers = [
        { side: -1, z: 72, halfW: 12.5, widthZ: 3.4, depthX: 7.4, reach: 6.8, speed: 1.45, phase: 0.0, color: '#c82333' },
        { side: 1,  z: 88, halfW: 12.5, widthZ: 3.4, depthX: 7.4, reach: 6.8, speed: 1.55, phase: 2.1, color: '#1e6b4b' },
        { side: -1, z: 104, halfW: 12.5, widthZ: 3.4, depthX: 7.4, reach: 7.2, speed: 1.65, phase: 4.0, color: '#d49428' },
        { side: 1,  z: 118, halfW: 12.5, widthZ: 3.4, depthX: 7.4, reach: 7.2, speed: 1.65, phase: 1.1, color: '#c82333' }
    ];

    // [장애물 4] 솟아오르는 얼음 가시 (폴가이즈: 주기적 바닥 함정)
    const iceSpikes = [
        { x: -6.5, z: 132, cycle: 4.0, offset: 0.0, radius: 1.55 },
        { x: 0.0,  z: 132, cycle: 4.0, offset: 2.0, radius: 1.55 },
        { x: 6.5,  z: 132, cycle: 4.0, offset: 0.6, radius: 1.55 },
        { x: -7.0, z: 154, cycle: 3.8, offset: 1.2, radius: 1.6 },
        { x: 7.0,  z: 154, cycle: 3.8, offset: 2.9, radius: 1.6 },
        { x: -5.2, z: 176, cycle: 3.6, offset: 0.5, radius: 1.6 },
        { x: 0.0,  z: 176, cycle: 3.6, offset: 2.2, radius: 1.65 },
        { x: 5.2,  z: 176, cycle: 3.6, offset: 1.1, radius: 1.6 },
        { x: -6.8, z: 187, cycle: 3.5, offset: 2.4, radius: 1.55 },
        { x: 0.0,  z: 187, cycle: 3.5, offset: 0.8, radius: 1.55 },
        { x: 6.8,  z: 187, cycle: 3.5, offset: 2.0, radius: 1.55 },
        { x: -5.5, z: 325, cycle: 3.4, offset: 0.4, radius: 1.55 },
        { x: 0.0,  z: 325, cycle: 3.4, offset: 2.0, radius: 1.55 },
        { x: 5.5,  z: 325, cycle: 3.4, offset: 1.2, radius: 1.55 }
    ];

    // [장애물 5] 회전 리스 턴테이블 디스크 (폴가이즈: Dizzy Heights 회전 원판)
    const turntables = [
        { x: -5.0, z: 143, radius: 4.9, omega: 1.55 },
        { x: 5.0,  z: 143, radius: 4.9, omega: -1.55 },
        { x: 0.0,  z: 165, radius: 5.8, omega: 1.75 }
    ];

    // [장애물 6] 끊어진 땅 스프링 드럼 점프대 (폴가이즈: Lily Leapers / 갭 점프)
    const jumpPads = [
        { x: -6.8, z: 208.2, power: 15.0 },
        { x: 6.8,  z: 208.2, power: 15.0 },
        { x: -6.5, z: 230.2, power: 15.4 },
        { x: 6.5,  z: 230.2, power: 15.4 },
        { x: -7.0, z: 250.2, power: 15.8 },
        { x: 0.0,  z: 250.2, power: 15.8 },
        { x: 7.0,  z: 250.2, power: 15.8 }
    ];

    // [장애물 7] 흔들리는 거대 황금 종 진자 (폴가이즈: Wrecking Ball / 진자)
    const pendulums = [
        { z: 202, pivotY: 11.2, length: 9.2, maxAngle: 0.88, speed: 1.65, phase: 0.0, bobRadius: 1.65 },
        { z: 224, pivotY: 11.2, length: 9.2, maxAngle: 0.92, speed: 1.80, phase: 2.0, bobRadius: 1.65 },
        { z: 244, pivotY: 11.2, length: 9.2, maxAngle: 0.90, speed: 1.90, phase: 4.1, bobRadius: 1.65 },
        { z: 302, pivotY: 11.4, length: 9.4, maxAngle: 0.95, speed: 2.00, phase: 1.2, bobRadius: 1.70 }
    ];

    // [장애물 8] 쏟아지는 별똥별 (5구역 270~332m 자동 스폰 + 방해꾼 투척)

    return {
        id: 'classic',
        name: '눈꽃 장애물 질주',
        theme: 'classic',
        finishZ: 338,
        totalLength: 338,
        starMinZ: 270,
        starMaxZ: 332,
        starTriggerZ: 240,
        finishBounds: { zStart: 336, zMax: 365.5, xMax: 13.5 },
        zones: [
            { num: 1, name: '출발 광장', minZ: 0, maxZ: 54, color: '#1e6b4b' },
            { num: 2, name: '사슴과 선물 벽', minZ: 54, maxZ: 124, color: '#c82333' },
            { num: 3, name: '얼음과 턴테이블', minZ: 124, maxZ: 194, color: '#2b7ea1' },
            { num: 4, name: '끊어진 땅과 종', minZ: 194, maxZ: 266, color: '#b7791f' },
            { num: 5, name: '별똥별 파이널', minZ: 266, maxZ: 368, color: '#8f2d56' }
        ],
        segments,
        checkpoints,
        jumpPads,
        boostPads: [],
        deerLanes,
        iceSpikes,
        pillars,
        sweepers,
        pushers,
        turntables,
        pendulums
    };
}

// =========================================================================
// 1-B. 신규 맵 2: 지그재그 설산 코스 (폴가이즈 갈림길 · 지그재그 공중섬 · 징검다리 · 부스터 하이웨이)
// =========================================================================
function createZigZagMapConfig() {
    const segments = [
        // 1구역: 설산 출발 광장 (-6 ~ 42m)
        { id: 'z_start', zStart: -6, zEnd: 42, xCenter: 0, halfWidth: 14, y: 0, zone: 1, style: 'start' },
        // 2구역: 양갈래 갈림길 (좌측 안전/푸셔 루트 vs 우측 고속 부스터 루트 · 중앙 협곡 개방!)
        { id: 'z_fork_l', zStart: 42, zEnd: 112, xCenter: -9.0, halfWidth: 5.6, y: 0, zone: 2, style: 'deer' },
        { id: 'z_fork_r', zStart: 42, zEnd: 112, xCenter: 9.0, halfWidth: 5.6, y: 0, zone: 2, style: 'ice' },
        // 합류 체크포인트 (112 ~ 124m)
        { id: 'z_merge1', zStart: 112, zEnd: 124, xCenter: 0, halfWidth: 14.2, y: 0, zone: 3, style: 'start' },
        // 3구역: 지그재그 S자 공중섬 (서쪽 섬 -> 중앙 교차 다리 -> 동쪽 섬 -> 중앙 복귀)
        { id: 'z_west_isle', zStart: 124, zEnd: 154, xCenter: -7.5, halfWidth: 7.2, y: 0, zone: 3, style: 'ice' },
        { id: 'z_cross_mid', zStart: 148, zEnd: 162, xCenter: 0, halfWidth: 5.8, y: 0, zone: 3, style: 'bridge' },
        { id: 'z_east_isle', zStart: 156, zEnd: 186, xCenter: 7.5, halfWidth: 7.2, y: 0, zone: 3, style: 'deer' },
        { id: 'z_merge2', zStart: 184, zEnd: 196, xCenter: 0, halfWidth: 12.5, y: 0, zone: 4, style: 'gap' },
        // 4구역: 트램펄린 징검다리 협곡 (Lily Leapers 스타일 공중 섬 점프 호핑!)
        { id: 'z_pad_1l', zStart: 196, zEnd: 209, xCenter: -7.5, halfWidth: 4.8, y: 0, zone: 4, style: 'gap' },
        { id: 'z_pad_1r', zStart: 196, zEnd: 209, xCenter: 7.5, halfWidth: 4.8, y: 0, zone: 4, style: 'gap' },
        { id: 'z_pad_2c', zStart: 214, zEnd: 229, xCenter: 0, halfWidth: 7.8, y: 0, zone: 4, style: 'start' },
        { id: 'z_pad_3l', zStart: 234, zEnd: 248, xCenter: -7.5, halfWidth: 4.8, y: 0, zone: 4, style: 'gap' },
        { id: 'z_pad_3r', zStart: 234, zEnd: 248, xCenter: 7.5, halfWidth: 4.8, y: 0, zone: 4, style: 'gap' },
        // 5구역: 하이퍼 부스터 결승 하이웨이 (252 ~ 326m)
        { id: 'z_highway', zStart: 252, zEnd: 326, xCenter: 0, halfWidth: 13.0, y: 0, zone: 5, style: 'star' },
        // 외곽 차단 결승 광장 (326 ~ 358m)
        { id: 'z_finish', zStart: 326, zEnd: 358, xCenter: 0, halfWidth: 15.0, y: 0, zone: 5, style: 'finish' }
    ];

    const checkpoints = [
        { idx: 0, x: 0, z: 6, label: '1구간', zone: 1 },
        { idx: 1, x: -9, z: 48, label: '2구간', zone: 2 },
        { idx: 2, x: 0, z: 117, label: '3구간', zone: 3 },
        { idx: 3, x: 0, z: 189, label: '4구간', zone: 4 },
        { idx: 4, x: 0, z: 257, label: '5구간', zone: 5 }
    ];

    const pillars = [
        { x: -9.0, z: 54, radius: 1.2 },
        { x: -7.2, z: 80, radius: 1.2 },
        { x: 9.0,  z: 66, radius: 1.15 }
    ];

    const sweepers = [
        { x: 0.0, z: 28, radius: 5.4, speed: 1.45, dir: 1, phase: 0.0, beamY: 0.95 },
        { x: 0.0, z: 155, radius: 4.8, speed: 1.65, dir: -1, phase: 0.8, beamY: 0.95 },
        { x: 0.0, z: 221, radius: 5.5, speed: 1.60, dir: 1, phase: 1.5, beamY: 0.95 }
    ];

    const deerLanes = [
        { z: 74, dir: 1, speed: 10.5, count: 2, span: 12, xCenter: 9.0, phase: 0.0 },
        { z: 98, dir: -1, speed: 11.2, count: 2, span: 12, xCenter: 9.0, phase: 1.4 },
        { z: 288, dir: 1, speed: 13.0, count: 3, span: 28, xCenter: 0, phase: 0.5 },
        { z: 312, dir: -1, speed: 13.6, count: 3, span: 28, xCenter: 0, phase: 2.0 }
    ];

    const pushers = [
        { side: -1, xCenter: -9.0, z: 66, halfW: 5.6, widthZ: 3.2, depthX: 5.4, reach: 4.8, speed: 1.55, phase: 0.0, color: '#c82333' },
        { side: 1,  xCenter: -9.0, z: 94, halfW: 5.6, widthZ: 3.2, depthX: 5.4, reach: 4.8, speed: 1.65, phase: 2.2, color: '#1e6b4b' },
        { side: 1,  xCenter: 7.5,  z: 178, halfW: 7.2, widthZ: 3.4, depthX: 6.0, reach: 5.4, speed: 1.60, phase: 1.0, color: '#d49428' }
    ];

    const iceSpikes = [
        { x: -10.5, z: 130, cycle: 3.8, offset: 0.0, radius: 1.5 },
        { x: -4.5,  z: 130, cycle: 3.8, offset: 1.9, radius: 1.5 },
        { x: 4.5,   z: 162, cycle: 3.6, offset: 0.7, radius: 1.5 },
        { x: 10.5,  z: 162, cycle: 3.6, offset: 2.4, radius: 1.5 },
        { x: -6.2,  z: 274, cycle: 3.4, offset: 0.2, radius: 1.6 },
        { x: 0.0,   z: 274, cycle: 3.4, offset: 1.8, radius: 1.6 },
        { x: 6.2,   z: 274, cycle: 3.4, offset: 0.9, radius: 1.6 },
        { x: -5.0,  z: 300, cycle: 3.3, offset: 1.4, radius: 1.6 },
        { x: 5.0,   z: 300, cycle: 3.3, offset: 0.1, radius: 1.6 }
    ];

    const turntables = [
        { x: -7.5, z: 141, radius: 5.4, omega: 1.75 },
        { x: 7.5,  z: 171, radius: 5.4, omega: -1.75 }
    ];

    const jumpPads = [
        { x: -7.5, z: 207.2, power: 15.6 },
        { x: 7.5,  z: 207.2, power: 15.6 },
        { x: -4.8, z: 227.2, power: 15.8 },
        { x: 4.8,  z: 227.2, power: 15.8 },
        { x: -7.5, z: 246.2, power: 15.8 },
        { x: 7.5,  z: 246.2, power: 15.8 }
    ];

    // 골든 스피드 부스터 발판 (맵 2 시그니처: 밟으면 터보 가속!)
    const boostPads = [
        { x: -7.0, z: 18, radius: 2.3, boost: 21.0 },
        { x: 7.0,  z: 18, radius: 2.3, boost: 21.0 },
        { x: 9.0,  z: 56, radius: 2.2, boost: 21.5 },
        { x: 9.0,  z: 86, radius: 2.2, boost: 21.5 },
        { x: -5.5, z: 266, radius: 2.4, boost: 22.0 },
        { x: 5.5,  z: 266, radius: 2.4, boost: 22.0 },
        { x: 0.0,  z: 294, radius: 2.5, boost: 22.5 },
        { x: 0.0,  z: 316, radius: 2.5, boost: 22.5 }
    ];

    const pendulums = [
        { xCenter: -7.5, z: 240, pivotY: 11.0, length: 9.0, maxAngle: 0.72, speed: 1.85, phase: 0.0, bobRadius: 1.5, halfSpan: 5.2 },
        { xCenter: 7.5,  z: 240, pivotY: 11.0, length: 9.0, maxAngle: 0.72, speed: 1.85, phase: 2.2, bobRadius: 1.5, halfSpan: 5.2 },
        { xCenter: 0,    z: 282, pivotY: 11.4, length: 9.4, maxAngle: 0.94, speed: 1.95, phase: 0.4, bobRadius: 1.7, halfSpan: 12.6 },
        { xCenter: 0,    z: 306, pivotY: 11.4, length: 9.4, maxAngle: 0.94, speed: 2.05, phase: 2.6, bobRadius: 1.7, halfSpan: 12.6 }
    ];

    return {
        id: 'zigzag',
        name: '지그재그 설산 코스',
        theme: 'alpine',
        finishZ: 328,
        totalLength: 328,
        starMinZ: 264,
        starMaxZ: 322,
        starTriggerZ: 235,
        finishBounds: { zStart: 326, zMax: 355.5, xMax: 13.5 },
        zones: [
            { num: 1, name: '1구간', minZ: 0, maxZ: 42, color: '#1e6b4b' },
            { num: 2, name: '2구간', minZ: 42, maxZ: 112, color: '#227199' },
            { num: 3, name: '3구간', minZ: 112, maxZ: 196, color: '#c52233' },
            { num: 4, name: '4구간', minZ: 196, maxZ: 252, color: '#b87c1e' },
            { num: 5, name: '5구간', minZ: 252, maxZ: 358, color: '#8a2c48' }
        ],
        segments,
        checkpoints,
        jumpPads,
        boostPads,
        deerLanes,
        iceSpikes,
        pillars,
        sweepers,
        pushers,
        turntables,
        pendulums
    };
}

const MAPS = {
    classic: createDefaultMapConfig(),
    zigzag: createZigZagMapConfig()
};
const DEFAULT_MAP = MAPS.classic;
function getRoomMap(room) {
    return (room && MAPS[room.mapId]) ? MAPS[room.mapId] : DEFAULT_MAP;
}

// =========================================================================
// 2. 방 / 팀 / 참가자 관리 유틸
// =========================================================================
const rooms = new Map();
let nextClientId = 1;
let nextHazardId = 1;

function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 20; attempt++) {
        let code = '';
        for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
        if (!rooms.has(code)) return code;
    }
    return 'XMAS' + String(Math.floor(10 + Math.random() * 89));
}

function generateReconnectToken() {
    return crypto.randomBytes(12).toString('hex');
}

function safeSend(ws, obj) {
    if (!ws || ws.readyState !== 1) return;
    try {
        ws.send(JSON.stringify(obj));
    } catch (e) {}
}

function broadcastRoom(room, obj, filterFn = null) {
    const raw = JSON.stringify(obj);
    if (room.spectator && room.spectator.ws && room.spectator.ws.readyState === 1) {
        if (!filterFn || filterFn(room.spectator)) {
            try { room.spectator.ws.send(raw); } catch (e) {}
        }
    }
    room.players.forEach(p => {
        if (!p.ws || p.ws.readyState !== 1) return;
        if (filterFn && !filterFn(p)) return;
        // 백프레셔 방지: state 패킷 전송 시 버퍼가 밀린 클라이언트는 중간 프레임 스킵
        if (obj.type === 'state' && p.ws.bufferedAmount > 16384) return;
        try { p.ws.send(raw); } catch (e) {}
    });
}

function createTeamObj(teamId) {
    const pal = TEAM_PALETTE[(teamId - 1) % TEAM_PALETTE.length];
    return {
        id: teamId,
        name: `${teamId}팀`,
        themeName: pal.name,
        color: pal.color,
        hex: pal.hex,
        members: { P1: null, P2: null, P3: null, P4: null }, // clientId or null
        // 물리 상태
        x: 0, y: 0.7, z: 4,
        vx: 0, vy: 0, vz: 0,
        yaw: 0, // 0 = +Z 방향 (결승선 향함)
        forwardSpeed: 0,
        steerAngle: 0,
        throttleCharge: 0,
        reverseCharge: 0,
        knockbackX: 0,
        knockbackZ: 0,
        grounded: true,
        lastGroundedAt: 0,
        lastJumpAt: 0,
        lastJumpLeftAt: 0,
        lastJumpRightAt: 0,
        hitCooldownUntil: 0,
        padCooldownUntil: 0,
        giftCooldownUntil: 0,
        checkpointIdx: 0,
        finished: false,
        finishTimeMs: 0,
        rank: 0,
        falls: 0,
        hits: 0,
        inputs: { accel: false, left: false, right: false, reverse: false, jump: false, brake: false },
        memberInputs: {}, // clientId -> { accel: bool, ... }
        customArt: { face: [], car: [] } // 협동 드로잉 스트로크 [x0, y0, x1, y1, color, size]
    };
}

function getTeamMemberCount(team) {
    return SEAT_ROLES.reduce((acc, r) => acc + (team.members[r] ? 1 : 0), 0);
}

function removePlayerFromCurrentAssignment(room, player) {
    if (player.teamId) {
        const team = room.teams.get(player.teamId);
        if (team) {
            SEAT_ROLES.forEach(r => {
                if (team.members[r] === player.id) team.members[r] = null;
            });
            delete team.memberInputs[player.id];
            recomputeTeamInputs(room, team);
        }
    }
    player.teamId = null;
    player.seat = null;
    player.role = 'saboteur';
}

function assignPlayerToTeam(room, player, teamId, preferredSeat = null) {
    removePlayerFromCurrentAssignment(room, player);
    if (!teamId || teamId === 'saboteur') {
        player.role = 'saboteur';
        player.teamId = null;
        player.seat = null;
        return true;
    }
    let team = room.teams.get(teamId);
    if (!team) {
        team = createTeamObj(teamId);
        room.teams.set(teamId, team);
    }
    let chosenSeat = null;
    if (preferredSeat && SEAT_ROLES.includes(preferredSeat) && !team.members[preferredSeat]) {
        chosenSeat = preferredSeat;
    } else {
        chosenSeat = SEAT_ROLES.find(r => !team.members[r]) || null;
    }
    if (!chosenSeat) return false;

    team.members[chosenSeat] = player.id;
    team.memberInputs[player.id] = { accel: false, left: false, right: false, reverse: false, jump: false, brake: false };
    player.role = 'racer';
    player.teamId = teamId;
    player.seat = chosenSeat;
    return true;
}

// 4인 기준 자동 분배: 대기 중인 방해꾼 풀에 4명이 모이면 자동으로 새 4인 팀 결성!
function tryFormFullTeamsFromSaboteurs(room) {
    const saboteurs = [];
    room.players.forEach(p => {
        if (p.role === 'saboteur') saboteurs.push(p);
    });
    while (saboteurs.length >= 4) {
        const squad = saboteurs.splice(0, 4);
        // 빈 팀 번호 찾기 (1..8)
        let newTeamId = 1;
        while (room.teams.has(newTeamId) && getTeamMemberCount(room.teams.get(newTeamId)) > 0) {
            newTeamId++;
        }
        if (!room.teams.has(newTeamId)) {
            room.teams.set(newTeamId, createTeamObj(newTeamId));
        }
        squad.forEach((p, idx) => {
            assignPlayerToTeam(room, p, newTeamId, SEAT_ROLES[idx]);
        });
    }
    cleanupEmptyTeams(room);
}

// 관전자 원클릭: 전체 인원 4명 기준 자동 재배정 (4명×K팀 + 잔여 방해꾼)
function autoDistributeAllPlayers(room, shuffle = false) {
    const list = Array.from(room.players.values());
    if (shuffle) {
        for (let i = list.length - 1; i > 0; i--) {
            const j = Math.floor(Math.random() * (i + 1));
            [list[i], list[j]] = [list[j], list[i]];
        }
    }
    room.teams.clear();
    list.forEach(p => {
        p.teamId = null;
        p.seat = null;
        p.role = 'saboteur';
    });

    const fullTeamCount = Math.floor(list.length / 4);
    for (let t = 0; t < fullTeamCount; t++) {
        const teamId = t + 1;
        room.teams.set(teamId, createTeamObj(teamId));
        for (let s = 0; s < 4; s++) {
            const p = list[t * 4 + s];
            assignPlayerToTeam(room, p, teamId, SEAT_ROLES[s]);
        }
    }
    // 나머지 (list.length % 4)명은 자동으로 saboteur 유지!
}

function cleanupEmptyTeams(room) {
    if (room.phase !== 'lobby') return;
    for (const [tid, team] of room.teams.entries()) {
        if (getTeamMemberCount(team) === 0 && !team.manualKeep) {
            room.teams.delete(tid);
        }
    }
}

function getLobbySnapshot(room) {
    const teamsArr = [];
    const sortedTeamIds = Array.from(room.teams.keys()).sort((a, b) => a - b);
    sortedTeamIds.forEach(tid => {
        const t = room.teams.get(tid);
        const members = {};
        SEAT_ROLES.forEach(r => {
            const cid = t.members[r];
            const p = cid ? room.players.get(cid) : null;
            members[r] = p ? { id: p.id, nickname: p.nickname } : null;
        });
        teamsArr.push({
            id: t.id,
            name: t.name,
            themeName: t.themeName,
            color: t.color,
            members,
            customArt: t.customArt || { face: [], car: [] }
        });
    });

    const playersArr = [];
    room.players.forEach(p => {
        playersArr.push({
            id: p.id,
            nickname: p.nickname,
            role: p.role,
            teamId: p.teamId,
            seat: p.seat,
            sabotageHits: p.sabotageHits || 0
        });
    });

    return {
        type: 'lobby',
        roomCode: room.code,
        mapId: room.mapId || 'classic',
        phase: room.phase,
        totalPlayers: room.players.size,
        teams: teamsArr,
        players: playersArr
    };
}

function broadcastLobby(room) {
    broadcastRoom(room, getLobbySnapshot(room));
}

// =========================================================================
// 3. 역할별 권한 검사 & 팀 입력 합산 (빈 좌석 공용 대행 지원)
// =========================================================================
function canPlayerControlTeam(team, seat, ctrl) {
    if (!seat) return false;
    if (ctrl === 'accel') return seat === 'P1' || !team.members.P1;
    if (ctrl === 'left') return seat === 'P2' || !team.members.P2;
    if (ctrl === 'right') return seat === 'P3' || !team.members.P3;
    if (ctrl === 'reverse') return seat === 'P4' || !team.members.P4;
    if (ctrl === 'brake') return seat === 'P4' || !team.members.P4;
    if (ctrl === 'gift') return seat === 'P4' || !team.members.P4;
    if (ctrl === 'jump') {
        if (seat === 'P2' || seat === 'P3') return true;
        if (!team.members.P2 && !team.members.P3) return true;
        return false;
    }
    return false;
}

function recomputeTeamInputs(room, team) {
    CTRL_KEYS.forEach(k => { team.inputs[k] = false; });
    for (const [cidStr, inp] of Object.entries(team.memberInputs)) {
        const p = room.players.get(Number(cidStr));
        if (!p || p.teamId !== team.id) continue;
        CTRL_KEYS.forEach(k => {
            if (inp[k] && canPlayerControlTeam(team, p.seat, k)) {
                team.inputs[k] = true;
            }
        });
    }
}

// =========================================================================
// 4. 서버 권위 물리 엔진 (25Hz 시뮬레이션: 40ms 고정 스텝)
// =========================================================================
function isOnGround(mapCfg, x, z) {
    const segs = mapCfg.segments;
    for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const xc = s.xCenter || 0;
        if (z >= s.zStart && z <= s.zEnd && Math.abs(x - xc) <= s.halfWidth) {
            return s.y;
        }
    }
    return null;
}

function getActiveTeamsSorted(room) {
    return Array.from(room.teams.values())
        .filter(t => getTeamMemberCount(t) > 0)
        .sort((a, b) => a.id - b.id);
}

function placeTeamAtCheckpoint(mapCfg, team, cpIdx, laneIdx, totalTeams) {
    const cp = mapCfg.checkpoints[cpIdx] || mapCfg.checkpoints[0];
    const baseX = cp.x || 0;
    const spacing = Math.min(3.2, 16 / Math.max(1, totalTeams));
    const startX = baseX - ((totalTeams - 1) * spacing) / 2 + laneIdx * spacing;
    team.x = startX;
    team.y = 0.7;
    team.z = cp.z;
    team.vx = 0;
    team.vy = 0;
    team.vz = 0;
    team.yaw = 0;
    team.forwardSpeed = 0;
    team.steerAngle = 0;
    team.throttleCharge = 0;
    team.reverseCharge = 0;
    team.knockbackX = 0;
    team.knockbackZ = 0;
    team.grounded = true;
    team.lastGroundedAt = Date.now();
}

function applyTeamKnockback(room, team, srcX, srcZ, strength, upPop, label, attackerPlayer = null) {
    const now = Date.now();
    if (now < team.hitCooldownUntil || team.finished) return false;
    team.hitCooldownUntil = now + 750;

    let dx = team.x - srcX;
    let dz = team.z - srcZ;
    let len = Math.hypot(dx, dz);
    if (len < 0.05) {
        dx = (Math.random() - 0.5);
        dz = -1;
        len = Math.hypot(dx, dz) || 1;
    }
    const launch = strength * 2.0;
    team.knockbackX = (dx / len) * launch;
    team.knockbackZ = (dz / len) * launch;
    team.vy = Math.max(team.vy, upPop * 1.15);
    team.grounded = false;
    team.lastGroundedAt = 0;
    team.forwardSpeed *= 0.25;
    team.throttleCharge = 0;
    team.hits++;

    if (attackerPlayer) {
        attackerPlayer.sabotageHits = (attackerPlayer.sabotageHits || 0) + 1;
    }

    broadcastRoom(room, {
        type: 'event',
        event: 'hit',
        teamId: team.id,
        x: Math.round(team.x * 10) / 10,
        y: Math.round(team.y * 10) / 10,
        z: Math.round(team.z * 10) / 10,
        label,
        attacker: attackerPlayer ? attackerPlayer.nickname : null
    });
    return true;
}

function startRace(room) {
    const activeTeams = getActiveTeamsSorted(room);
    if (activeTeams.length === 0) {
        if (room.spectator) {
            safeSend(room.spectator.ws, {
                type: 'toast',
                tone: 'danger',
                msg: '출발할 팀이 없습니다! 4명이 모이거나 관전자가 참가자를 팀에 배정해 주세요.'
            });
        }
        return;
    }

    room.phase = 'countdown';
    room.raceStartedAt = Date.now() + 3000;
    room.simTime = 0;
    room.finishCount = 0;
    room.fallingStars = [];
    room.saboteurHazards = [];
    room.giftProjectiles = [];
    room.nextStarSpawnAt = 1.2;

    room.players.forEach(p => {
        p.sabotageHits = 0;
        p.skillCooldowns = { snowball: 0, star: 0, deer: 0 };
    });

    const mapCfg = getRoomMap(room);
    activeTeams.forEach((team, idx) => {
        team.checkpointIdx = 0;
        team.finished = false;
        team.finishTimeMs = 0;
        team.rank = idx + 1;
        team.falls = 0;
        team.hits = 0;
        team.hitCooldownUntil = 0;
        team.padCooldownUntil = 0;
        team.giftCooldownUntil = 0;
        CTRL_KEYS.forEach(k => { team.inputs[k] = false; });
        Object.keys(team.memberInputs).forEach(cid => {
            CTRL_KEYS.forEach(k => { team.memberInputs[cid][k] = false; });
        });
        placeTeamAtCheckpoint(mapCfg, team, 0, idx, activeTeams.length);
    });

    broadcastLobby(room);
    broadcastRoom(room, {
        type: 'raceStart',
        countdownMs: 3000,
        map: mapCfg
    });

    if (room.tickTimer) clearInterval(room.tickTimer);
    room.lastTickAt = Date.now();
    room.tickTimer = setInterval(() => tickRoom(room), 40); // 25Hz
}

function stopRaceToLobby(room) {
    if (room.tickTimer) {
        clearInterval(room.tickTimer);
        room.tickTimer = null;
    }
    room.phase = 'lobby';
    room.fallingStars = [];
    room.saboteurHazards = [];
    room.giftProjectiles = [];
    cleanupEmptyTeams(room);
    broadcastLobby(room);
    broadcastRoom(room, { type: 'returnLobby' });
}

function spawnAutoFallingStar(room) {
    const mapCfg = getRoomMap(room);
    const minZ = mapCfg.starMinZ || 270;
    const maxZ = mapCfg.starMaxZ || 332;
    const x = (Math.random() - 0.5) * 22;
    const z = minZ + Math.random() * (maxZ - minZ);
    room.fallingStars.push({
        id: nextHazardId++,
        x: Math.round(x * 10) / 10,
        z: Math.round(z * 10) / 10,
        spawnT: room.simTime,
        impactT: room.simTime + 1.35,
        radius: 2.6,
        impacted: false,
        attackerId: null
    });
}

function handleSaboteurThrow(room, player, msg) {
    if (room.phase !== 'playing' || player.role !== 'saboteur') return;
    const kind = msg.kind;
    if (!['snowball', 'star', 'deer'].includes(kind)) return;

    const now = Date.now();
    const cooldownMs = kind === 'snowball' ? 2400 : (kind === 'star' ? 3800 : 5200);
    if (!player.skillCooldowns) player.skillCooldowns = { snowball: 0, star: 0, deer: 0 };
    if (now < (player.skillCooldowns[kind] || 0)) return;
    player.skillCooldowns[kind] = now + cooldownMs;

    // 좌표 클램프 (출발 직후 및 결승 광장은 투척 금지)
    const tx = Math.max(-12, Math.min(12, Number(msg.x) || 0));
    const tz = Math.max(18, Math.min(332, Number(msg.z) || 40));

    if (kind === 'snowball') {
        room.saboteurHazards.push({
            id: nextHazardId++,
            kind: 'snowball',
            x: Math.round(tx * 10) / 10,
            z: Math.round(tz * 10) / 10,
            spawnT: room.simTime,
            impactT: room.simTime + 0.85,
            endT: room.simTime + 1.3,
            radius: 2.6,
            triggered: false,
            attackerId: player.id,
            attackerName: player.nickname
        });
    } else if (kind === 'star') {
        room.fallingStars.push({
            id: nextHazardId++,
            x: Math.round(tx * 10) / 10,
            z: Math.round(tz * 10) / 10,
            spawnT: room.simTime,
            impactT: room.simTime + 1.2,
            radius: 3.3,
            impacted: false,
            attackerId: player.id,
            attackerName: player.nickname
        });
    } else if (kind === 'deer') {
        const dir = Math.random() < 0.5 ? 1 : -1;
        room.saboteurHazards.push({
            id: nextHazardId++,
            kind: 'deer',
            x: dir > 0 ? -15 : 15,
            z: Math.round(tz * 10) / 10,
            dir,
            speed: 14.5,
            spawnT: room.simTime,
            endT: room.simTime + 2.3,
            radius: 1.5,
            attackerId: player.id,
            attackerName: player.nickname
        });
    }

    safeSend(player.ws, {
        type: 'skillAck',
        kind,
        cooldownMs
    });
}

// P4(후진 담당) 전용 10초 쿨타임 선물 상자 투척 (상대 팀 날리기!)
function handleTeamGiftThrow(room, player) {
    if (room.phase !== 'playing' || player.role !== 'racer' || !player.teamId) return;
    const team = room.teams.get(player.teamId);
    if (!team || team.finished) return;
    if (!canPlayerControlTeam(team, player.seat, 'gift')) return;

    const now = Date.now();
    if (now < (team.giftCooldownUntil || 0)) return;
    team.giftCooldownUntil = now + 10000;

    const fwdX = Math.sin(team.yaw);
    const fwdZ = Math.cos(team.yaw);
    const launchSpeed = 27.5 + Math.max(0, team.forwardSpeed) * 0.55;
    if (!room.giftProjectiles) room.giftProjectiles = [];
    room.giftProjectiles.push({
        id: nextHazardId++,
        ownerTeamId: team.id,
        color: team.color || '#c52233',
        x: team.x + fwdX * 2.1,
        y: team.y + 1.1,
        z: team.z + fwdZ * 2.1,
        vx: fwdX * launchSpeed,
        vy: 8.2,
        vz: fwdZ * launchSpeed,
        endT: room.simTime + 2.2
    });
    broadcastRoom(room, { type: 'event', event: 'giftThrow', teamId: team.id, x: team.x, y: team.y + 1, z: team.z });
}

function tickRoom(room) {
    const now = Date.now();
    const dt = Math.min(0.06, Math.max(0.01, (now - room.lastTickAt) / 1000));
    room.lastTickAt = now;

    if (room.phase === 'countdown') {
        const remain = room.raceStartedAt - now;
        if (remain <= 0) {
            room.phase = 'playing';
            room.raceActualStartAt = now;
            broadcastRoom(room, { type: 'event', event: 'go' });
        }
        sendStateSnapshot(room, Math.max(0, remain));
        return;
    }

    if (room.phase !== 'playing') return;

    room.simTime += dt;
    const simT = room.simTime;
    const activeTeams = getActiveTeamsSorted(room);
    const mapCfg = getRoomMap(room);

    // 1) 5구역 자동 별똥별 스포너
    const maxZ = activeTeams.reduce((m, t) => Math.max(m, t.z), 0);
    if (maxZ > (mapCfg.starTriggerZ || 240) && simT >= room.nextStarSpawnAt) {
        spawnAutoFallingStar(room);
        if (Math.random() < 0.45) spawnAutoFallingStar(room);
        room.nextStarSpawnAt = simT + 0.55 + Math.random() * 0.45;
    }

    // 2) 별똥별 충돌 및 만료 처리
    for (let i = room.fallingStars.length - 1; i >= 0; i--) {
        const st = room.fallingStars[i];
        if (!st.impacted && simT >= st.impactT) {
            st.impacted = true;
            const attacker = st.attackerId ? room.players.get(st.attackerId) : null;
            activeTeams.forEach(team => {
                if (team.finished) return;
                const d = Math.hypot(team.x - st.x, team.z - st.z);
                if (d < st.radius + 1.15 && team.y < 3.5) {
                    const lbl = attacker ? `${attacker.nickname}의 별똥별에 피격!` : '쏟아지는 별에 맞았습니다!';
                    applyTeamKnockback(room, team, st.x, st.z, 13.0, 8.2, lbl, attacker);
                }
            });
            broadcastRoom(room, { type: 'event', event: 'starImpact', x: st.x, z: st.z, radius: st.radius });
        }
        if (simT > st.impactT + 0.55) {
            room.fallingStars.splice(i, 1);
        }
    }

    // 3) 방해꾼 동적 장애물(눈덩이, 폭주 사슴) 업데이트
    for (let i = room.saboteurHazards.length - 1; i >= 0; i--) {
        const h = room.saboteurHazards[i];
        const attacker = h.attackerId ? room.players.get(h.attackerId) : null;

        if (h.kind === 'snowball') {
            if (!h.triggered && simT >= h.impactT) {
                h.triggered = true;
                activeTeams.forEach(team => {
                    if (team.finished) return;
                    const d = Math.hypot(team.x - h.x, team.z - h.z);
                    if (d < h.radius + 1.1 && team.y < 3.2) {
                        applyTeamKnockback(room, team, h.x, h.z, 12.0, 7.0, `${h.attackerName}의 얼음 폭탄 적중!`, attacker);
                    }
                });
                broadcastRoom(room, { type: 'event', event: 'snowImpact', x: h.x, z: h.z });
            }
        } else if (h.kind === 'deer') {
            h.x += h.dir * h.speed * dt;
            activeTeams.forEach(team => {
                if (team.finished) return;
                if (Math.abs(team.z - h.z) < 1.8 && Math.abs(team.x - h.x) < 1.9 && team.y < 2.6) {
                    applyTeamKnockback(room, team, h.x, h.z, 13.5, 7.6, `${h.attackerName}의 폭주 사슴에 치였습니다!`, attacker);
                }
            });
        }

        if (simT >= h.endT) {
            room.saboteurHazards.splice(i, 1);
        }
    }

    // 3-B) 팀 P4(후진 담당) 선물 상자 투척물 시뮬레이션 & 상대 팀 날리기!
    if (room.giftProjectiles && room.giftProjectiles.length > 0) {
        for (let i = room.giftProjectiles.length - 1; i >= 0; i--) {
            const g = room.giftProjectiles[i];
            g.vy -= 18.5 * dt;
            g.x += g.vx * dt;
            g.y += g.vy * dt;
            g.z += g.vz * dt;

            let exploded = false;
            // 직격 판정 (상대 팀)
            for (let tIdx = 0; tIdx < activeTeams.length; tIdx++) {
                const other = activeTeams[tIdx];
                if (other.id === g.ownerTeamId || other.finished) continue;
                if (Math.hypot(other.x - g.x, other.z - g.z) < 2.85 && Math.abs(other.y - g.y) < 3.0) {
                    applyTeamKnockback(room, other, g.x - g.vx * 0.08, g.z - g.vz * 0.08, 13.0, 8.8, '선물 상자 피격');
                    exploded = true;
                    break;
                }
            }
            // 지면 착탄 시 범위 폭발 판정
            if (!exploded && g.y <= 0.65) {
                exploded = true;
                activeTeams.forEach(other => {
                    if (other.id === g.ownerTeamId || other.finished) return;
                    if (Math.hypot(other.x - g.x, other.z - g.z) < 4.0 && other.y < 3.6) {
                        applyTeamKnockback(room, other, g.x, g.z, 12.5, 8.5, '선물 상자 피격');
                    }
                });
            }
            if (exploded || simT >= g.endT || g.y < -8) {
                if (exploded) {
                    broadcastRoom(room, { type: 'event', event: 'giftImpact', x: Math.round(g.x * 10) / 10, y: Math.max(0.5, Math.round(g.y * 10) / 10), z: Math.round(g.z * 10) / 10 });
                }
                room.giftProjectiles.splice(i, 1);
            }
        }
    }

    // 4) 팀별 물리 업데이트
    activeTeams.forEach((team, tIdx) => {
        if (team.finished) return;

        const inp = team.inputs;
        const isBraking = !!inp.brake;

        // 좌/우 조향 (yaw = 0이 +Z 방향, 좌회전은 +yaw(+X), 우회전은 -yaw(-X))
        let steerInput = 0;
        if (inp.left) steerInput += 1;
        if (inp.right) steerInput -= 1;

        team.yaw += steerInput * 2.15 * dt;
        team.steerAngle += (steerInput * 0.42 - team.steerAngle) * Math.min(1, dt * 12);

        const fwdX = Math.sin(team.yaw);
        const fwdZ = Math.cos(team.yaw);

        const maxFwd = 13.8;
        const maxRev = -6.5;

        if (isBraking) {
            team.throttleCharge = Math.max(0, team.throttleCharge - dt * 3.5);
            team.reverseCharge = Math.max(0, team.reverseCharge - dt * 3.5);
            team.forwardSpeed *= Math.pow(0.03, dt);
            if (Math.abs(team.forwardSpeed) < 0.15) team.forwardSpeed = 0;
        } else {
            if (inp.accel) team.throttleCharge = Math.min(1, team.throttleCharge + dt * 0.65);
            else team.throttleCharge = Math.max(0, team.throttleCharge - dt * 1.6);

            if (inp.reverse) team.reverseCharge = Math.min(1, team.reverseCharge + dt * 0.7);
            else team.reverseCharge = Math.max(0, team.reverseCharge - dt * 1.8);

            if (inp.accel) {
                team.forwardSpeed += (3.2 + 16.5 * Math.pow(team.throttleCharge, 1.45)) * dt;
            }
            if (inp.reverse) {
                team.forwardSpeed -= (2.5 + 11.5 * Math.pow(team.reverseCharge, 1.4)) * dt;
            }
            if (!inp.accel && !inp.reverse) {
                team.forwardSpeed *= Math.pow(0.22, dt);
                if (Math.abs(team.forwardSpeed) < 0.08) team.forwardSpeed = 0;
            }
        }
        team.forwardSpeed = Math.max(maxRev, Math.min(maxFwd, team.forwardSpeed));

        // 점프 (코요테 타임 150ms + P2·P3 합동 슈퍼 점프!)
        const canJump = team.grounded || (now - team.lastGroundedAt < 150);
        if (inp.jump && canJump && now - team.lastJumpAt > 420) {
            const isSuper = team.lastJumpLeftAt > 0 && team.lastJumpRightAt > 0 && Math.abs(team.lastJumpLeftAt - team.lastJumpRightAt) < 420;
            team.vy = isSuper ? 14.8 : 12.2;
            team.grounded = false;
            team.lastGroundedAt = 0;
            team.y += 0.1;
            team.lastJumpAt = now;
            if (isSuper) {
                team.lastJumpLeftAt = 0;
                team.lastJumpRightAt = 0;
            }
            broadcastRoom(room, { type: 'event', event: 'jump', teamId: team.id, superJump: isSuper, x: team.x, y: team.y, z: team.z });
        }

        // 수평 이동
        team.vx = fwdX * team.forwardSpeed + team.knockbackX;
        team.vz = fwdZ * team.forwardSpeed + team.knockbackZ;
        team.x += team.vx * dt;
        team.z += team.vz * dt;

        // 출발선 뒤쪽 벽 제한
        if (team.z < -3) { team.z = -3; if (team.forwardSpeed < 0) team.forwardSpeed = 0; }

        // 넉백 감쇠
        const kbDecay = team.grounded ? Math.pow(0.06, dt) : Math.pow(0.45, dt);
        team.knockbackX *= kbDecay;
        team.knockbackZ *= kbDecay;
        if (Math.hypot(team.knockbackX, team.knockbackZ) < 0.08) {
            team.knockbackX = 0;
            team.knockbackZ = 0;
        }

        // 스프링 점프 발판
        if (now > team.padCooldownUntil) {
            for (let i = 0; i < (mapCfg.jumpPads || []).length; i++) {
                const jp = mapCfg.jumpPads[i];
                if (team.y < 1.8 && Math.hypot(team.x - jp.x, team.z - jp.z) < 2.15) {
                    team.vy = jp.power;
                    team.grounded = false;
                    team.lastGroundedAt = 0;
                    team.y += 0.15;
                    team.padCooldownUntil = now + 650;
                    broadcastRoom(room, { type: 'event', event: 'pad', teamId: team.id, x: jp.x, y: 0.4, z: jp.z });
                    break;
                }
            }
        }

        // 골든 스피드 부스터 발판 (맵 2 터보 가속!)
        if (team.grounded && (mapCfg.boostPads || []).length > 0) {
            for (let i = 0; i < mapCfg.boostPads.length; i++) {
                const bp = mapCfg.boostPads[i];
                if (Math.hypot(team.x - bp.x, team.z - bp.z) < (bp.radius || 2.3)) {
                    if (team.forwardSpeed < bp.boost - 1.5) {
                        team.forwardSpeed = bp.boost;
                        broadcastRoom(room, { type: 'event', event: 'boost', teamId: team.id, x: bp.x, y: 0.5, z: bp.z });
                    } else {
                        team.forwardSpeed = Math.max(team.forwardSpeed, bp.boost);
                    }
                    break;
                }
            }
        }

        // 워밍업 범퍼 기둥 충돌
        for (let i = 0; i < (mapCfg.pillars || []).length; i++) {
            const pil = mapCfg.pillars[i];
            const dist = Math.hypot(team.x - pil.x, team.z - pil.z);
            const minD = pil.radius + 1.05;
            if (dist < minD && dist > 0.01 && team.y < 3.0) {
                const push = (minD - dist);
                team.x += ((team.x - pil.x) / dist) * push;
                team.z += ((team.z - pil.z) / dist) * push;
                team.forwardSpeed *= 0.55;
            }
        }

        // [장애물 1] 회전 캔디케인 스위퍼 바 충돌 (점프로 회피 가능!)
        for (let i = 0; i < (mapCfg.sweepers || []).length; i++) {
            const sw = mapCfg.sweepers[i];
            if (Math.abs(team.z - sw.z) > sw.radius + 2.0) continue;
            const hubD = Math.hypot(team.x - sw.x, team.z - sw.z);
            if (hubD < 1.95 && hubD > 0.01 && team.y < 3.0) {
                const push = 1.95 - hubD;
                team.x += ((team.x - sw.x) / hubD) * push;
                team.z += ((team.z - sw.z) / hubD) * push;
                team.forwardSpeed *= 0.6;
            }
            if (team.y < 2.2) {
                const ang = simT * sw.speed * sw.dir + sw.phase;
                const ux = Math.cos(ang), uz = Math.sin(ang);
                const rx = team.x - sw.x, rz = team.z - sw.z;
                const proj = Math.max(-sw.radius, Math.min(sw.radius, rx * ux + rz * uz));
                const cx = sw.x + ux * proj, cz = sw.z + uz * proj;
                if (Math.hypot(team.x - cx, team.z - cz) < 1.18) {
                    const sign = proj >= 0 ? 1 : -1;
                    const tx = -uz * sw.dir * sign, tz = ux * sw.dir * sign;
                    applyTeamKnockback(room, team, team.x - tx, team.z - tz, 11.8, 6.8, '회전 캔디케인 바 충돌');
                    break;
                }
            }
        }

        // [장애물 2] 달려가는 사슴 충돌 판정
        for (let i = 0; i < (mapCfg.deerLanes || []).length; i++) {
            const lane = mapCfg.deerLanes[i];
            if (Math.abs(team.z - lane.z) > 2.2 || team.y > 2.6) continue;
            const lxc = lane.xCenter || 0;
            for (let dIdx = 0; dIdx < lane.count; dIdx++) {
                const progress = ((simT * lane.speed + lane.phase * 4.0 + (dIdx * lane.span / lane.count)) % lane.span);
                const deerX = lxc + (lane.dir > 0 ? (-lane.span / 2 + progress) : (lane.span / 2 - progress));
                if (Math.hypot(team.x - deerX, team.z - lane.z) < 1.85) {
                    applyTeamKnockback(room, team, deerX, lane.z, 12.2, 7.2, '사슴 충돌');
                    break;
                }
            }
        }

        // [장애물 3] 왕복 선물 푸셔 벽 충돌 판정
        for (let i = 0; i < (mapCfg.pushers || []).length; i++) {
            const pu = mapCfg.pushers[i];
            if (Math.abs(team.z - pu.z) > pu.widthZ * 0.5 + 1.3 || team.y > 3.6) continue;
            const wave = Math.sin(simT * pu.speed + pu.phase);
            const ext = Math.pow(wave * 0.5 + 0.5, 1.35) * pu.reach;
            const centerX = (pu.xCenter || 0) + pu.side * (pu.halfW + pu.depthX * 0.5 - ext);
            const halfX = pu.depthX * 0.5 + 0.95;
            const halfZ = pu.widthZ * 0.5 + 0.95;
            const dx = team.x - centerX;
            const dz = team.z - pu.z;
            if (Math.abs(dx) < halfX && Math.abs(dz) < halfZ) {
                const penX = halfX - Math.abs(dx);
                const penZ = halfZ - Math.abs(dz);
                if (penX < penZ) {
                    team.x += (dx >= 0 ? 1 : -1) * penX;
                    applyTeamKnockback(room, team, centerX, team.z, 10.5, 4.8, '선물 벽 충돌');
                } else {
                    team.z += (dz >= 0 ? 1 : -1) * penZ;
                    team.forwardSpeed *= 0.25;
                }
            }
        }

        // [장애물 4] 솟아오르는 얼음 기둥 충돌 판정
        for (let i = 0; i < (mapCfg.iceSpikes || []).length; i++) {
            const sp = mapCfg.iceSpikes[i];
            if (Math.abs(team.z - sp.z) > 3.0) continue;
            const localT = (simT + sp.offset) % sp.cycle;
            const eruptStart = sp.cycle * 0.62;
            const retractStart = sp.cycle * 0.86;
            const isActive = localT >= eruptStart && localT <= retractStart + 0.25;
            if (isActive && Math.hypot(team.x - sp.x, team.z - sp.z) < sp.radius + 0.85 && team.y < 3.0) {
                applyTeamKnockback(room, team, sp.x, sp.z, 11.2, 9.2, '얼음 기둥 충돌');
                break;
            }
        }

        // [장애물 5] 회전 리스 턴테이블
        if (team.grounded) {
            for (let i = 0; i < (mapCfg.turntables || []).length; i++) {
                const tt = mapCfg.turntables[i];
                const dx = team.x - tt.x;
                const dz = team.z - tt.z;
                if (Math.hypot(dx, dz) < tt.radius) {
                    const spinVx = -dz * tt.omega * 0.62;
                    const spinVz = dx * tt.omega * 0.62;
                    team.x += spinVx * dt;
                    team.z += spinVz * dt;
                    team.yaw += tt.omega * 0.14 * dt;
                    break;
                }
            }
        }

        // [장애물 7] 흔들리는 거대 황금 종 진자 충돌 판정
        for (let i = 0; i < (mapCfg.pendulums || []).length; i++) {
            const pe = mapCfg.pendulums[i];
            if (Math.abs(team.z - pe.z) > pe.bobRadius + 1.5) continue;
            const theta = Math.sin(simT * pe.speed + pe.phase) * pe.maxAngle;
            const bx = (pe.xCenter || 0) + Math.sin(theta) * pe.length;
            const by = pe.pivotY - Math.cos(theta) * pe.length;
            if (Math.hypot(team.x - bx, team.z - pe.z) < pe.bobRadius + 1.0 && Math.abs(team.y - by) < pe.bobRadius + 1.2) {
                const swingDir = Math.cos(simT * pe.speed + pe.phase) >= 0 ? 1 : -1;
                applyTeamKnockback(room, team, bx - swingDir * 2.0, pe.z, 13.5, 6.8, '거대 종 충돌');
                break;
            }
        }

        // 목표 지점(결승 광장) 도달 시 바깥으로 떨어지지 않도록 좌·우·뒤 외곽 벽 완전 차단!
        const fb = mapCfg.finishBounds;
        if (team.z >= fb.zStart) {
            if (team.x < -fb.xMax) { team.x = -fb.xMax; team.knockbackX = Math.max(0, team.knockbackX); }
            if (team.x > fb.xMax) { team.x = fb.xMax; team.knockbackX = Math.min(0, team.knockbackX); }
            if (team.z > fb.zMax) { team.z = fb.zMax; team.forwardSpeed = Math.min(0, team.forwardSpeed); team.knockbackZ = Math.min(0, team.knockbackZ); }
        }

        // 중력 & 지면 착지 (끊어진 땅 판정!)
        team.vy -= 25.0 * dt;
        team.y += team.vy * dt;

        const gY = isOnGround(mapCfg, team.x, team.z);
        const wheelOffset = 0.7;
        if (gY !== null && team.vy <= 0.5 && team.y <= gY + wheelOffset + 0.25 && team.y >= gY - 0.5) {
            team.y = gY + wheelOffset;
            team.vy = 0;
            team.grounded = true;
            team.lastGroundedAt = now;
        } else {
            team.grounded = false;
        }

        // 체크포인트 갱신
        for (let c = team.checkpointIdx + 1; c < mapCfg.checkpoints.length; c++) {
            if (team.z >= mapCfg.checkpoints[c].z && team.grounded) {
                team.checkpointIdx = c;
                broadcastRoom(room, {
                    type: 'event',
                    event: 'checkpoint',
                    teamId: team.id,
                    cpIdx: c,
                    label: mapCfg.checkpoints[c].label
                });
            }
        }

        // 추락 복귀 (끊어진 땅 또는 코스 밖 낙하!)
        if (team.y < -5.2) {
            team.falls++;
            placeTeamAtCheckpoint(mapCfg, team, team.checkpointIdx, tIdx, activeTeams.length);
            broadcastRoom(room, {
                type: 'event',
                event: 'fall',
                teamId: team.id,
                label: mapCfg.checkpoints[team.checkpointIdx].label
            });
        }

        // 결승선 도착! (결승 광장 안쪽에 안전 정차)
        if (team.z >= mapCfg.finishZ && !team.finished) {
            team.finished = true;
            room.finishCount++;
            team.rank = room.finishCount;
            team.finishTimeMs = Math.max(100, now - (room.raceActualStartAt || now));
            team.x = Math.max(-fb.xMax, Math.min(fb.xMax, team.x));
            team.z = Math.min(fb.zMax, Math.max(mapCfg.finishZ + 2, team.z));
            team.y = 0.7;
            team.vy = 0;
            team.forwardSpeed = 0;
            team.vx = 0;
            team.vz = 0;
            team.knockbackX = 0;
            team.knockbackZ = 0;
            broadcastRoom(room, {
                type: 'event',
                event: 'teamFinish',
                teamId: team.id,
                teamName: team.name,
                rank: team.rank,
                finishTimeMs: team.finishTimeMs
            });
        }
    });

    // 5) 팀 차량 간 폴가이즈 범퍼 밀치기 충돌
    for (let i = 0; i < activeTeams.length; i++) {
        const a = activeTeams[i];
        if (a.finished) continue;
        for (let j = i + 1; j < activeTeams.length; j++) {
            const b = activeTeams[j];
            if (b.finished) continue;
            if (Math.abs(a.y - b.y) > 1.8) continue;
            const dx = b.x - a.x;
            const dz = b.z - a.z;
            const dist = Math.hypot(dx, dz);
            const minDist = 2.35;
            if (dist < minDist && dist > 0.01) {
                const overlap = (minDist - dist) * 0.5;
                const nx = dx / dist;
                const nz = dz / dist;
                a.x -= nx * overlap;
                a.z -= nz * overlap;
                b.x += nx * overlap;
                b.z += nz * overlap;
                a.knockbackX -= nx * 4.4;
                a.knockbackZ -= nz * 4.4;
                b.knockbackX += nx * 4.4;
                b.knockbackZ += nz * 4.4;
            }
        }
    }

    // 6) 실시간 순위 계산 (완주 팀 우선 -> 진행 거리 z 순)
    const ranked = [...activeTeams].sort((a, b) => {
        if (a.finished && b.finished) return a.finishTimeMs - b.finishTimeMs;
        if (a.finished) return -1;
        if (b.finished) return 1;
        return b.z - a.z;
    });
    ranked.forEach((t, i) => { t.rank = i + 1; });

    // 전원 완주 시 경기 종료!
    if (activeTeams.length > 0 && activeTeams.every(t => t.finished)) {
        finishRace(room, ranked);
        return;
    }

    sendStateSnapshot(room, 0);
}

function finishRace(room, rankedTeams) {
    room.phase = 'finished';
    if (room.tickTimer) {
        clearInterval(room.tickTimer);
        room.tickTimer = null;
    }

    const mapCfg = getRoomMap(room);
    const rankings = rankedTeams.map(t => {
        const memberNames = SEAT_ROLES
            .map(r => (t.members[r] && room.players.get(t.members[r]) ? `${r}:${room.players.get(t.members[r]).nickname}` : null))
            .filter(Boolean);
        return {
            teamId: t.id,
            teamName: t.name,
            themeName: t.themeName,
            color: t.color,
            rank: t.rank,
            finished: t.finished,
            finishTimeMs: t.finishTimeMs,
            progressPct: Math.min(100, Math.max(0, Math.round((t.z / mapCfg.finishZ) * 100))),
            falls: t.falls,
            hits: t.hits,
            members: memberNames
        };
    });

    let topSaboteur = null;
    room.players.forEach(p => {
        if (p.role === 'saboteur') {
            if (!topSaboteur || (p.sabotageHits || 0) > topSaboteur.hits) {
                topSaboteur = { nickname: p.nickname, hits: p.sabotageHits || 0 };
            }
        }
    });

    broadcastRoom(room, {
        type: 'raceFinished',
        rankings,
        topSaboteur
    });
}

function sendStateSnapshot(room, countdownMs) {
    const r2 = (n) => Math.round(n * 100) / 100;
    const activeTeams = getActiveTeamsSorted(room);
    const nowTs = Date.now();
    const teamsPayload = activeTeams.map(t => ({
        id: t.id,
        x: r2(t.x), y: r2(t.y), z: r2(t.z),
        vx: r2(t.vx), vy: r2(t.vy), vz: r2(t.vz),
        yaw: r2(t.yaw),
        spd: r2(t.forwardSpeed),
        str: r2(t.steerAngle),
        cp: t.checkpointIdx,
        rk: t.rank,
        fin: t.finished ? 1 : 0,
        ft: t.finishTimeMs,
        gcd: Math.max(0, Math.round(((t.giftCooldownUntil || 0) - nowTs) / 100) * 100),
        inp: [
            t.inputs.accel ? 1 : 0,
            t.inputs.left ? 1 : 0,
            t.inputs.right ? 1 : 0,
            t.inputs.reverse ? 1 : 0,
            t.inputs.jump ? 1 : 0,
            t.inputs.brake ? 1 : 0
        ]
    }));

    const starsPayload = room.fallingStars.map(s => ({
        id: s.id, x: s.x, z: s.z, st: r2(s.spawnT), it: r2(s.impactT), r: s.radius, imp: s.impacted ? 1 : 0, by: s.attackerName || ''
    }));

    const hazardsPayload = room.saboteurHazards.map(h => ({
        id: h.id, k: h.kind, x: r2(h.x), z: h.z, dir: h.dir || 0, st: r2(h.spawnT), it: r2(h.impactT || 0), r: h.radius, by: h.attackerName || ''
    }));

    const giftsPayload = (room.giftProjectiles || []).map(g => ({
        id: g.id, x: r2(g.x), y: r2(g.y), z: r2(g.z), tid: g.ownerTeamId, col: g.color
    }));

    broadcastRoom(room, {
        type: 'state',
        phase: room.phase,
        cd: countdownMs,
        t: r2(room.simTime),
        teams: teamsPayload,
        stars: starsPayload,
        hazards: hazardsPayload,
        gifts: giftsPayload
    });
}

// =========================================================================
// 5. HTTP 정적 서빙 + WebSocket 서버 (단일 포트 · 학교 Wi-Fi 443 통과!)
// =========================================================================
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon'
};

const httpServer = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    if (cleanUrl === '/health') {
        let totalPlayers = 0;
        rooms.forEach(r => { totalPlayers += r.players.size + (r.spectator ? 1 : 0); });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: totalPlayers }));
        return;
    }

    const reqFile = cleanUrl === '/' ? '/index.html' : cleanUrl;
    const safePath = path.normalize(reqFile).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC_DIR, safePath);

    if (!fullPath.startsWith(PUBLIC_DIR)) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
    }

    fs.readFile(fullPath, (err, content) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Not Found');
            return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, {
            'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
            'Cache-Control': 'no-cache'
        });
        res.end(content);
    });
});

const wss = new WebSocketServer({ server: httpServer });
const RECONNECT_GRACE_MS = 35000;

function clearAllRoomDisconnectTimers(room) {
    if (!room) return;
    if (room.spectator && room.spectator.disconnectTimer) {
        clearTimeout(room.spectator.disconnectTimer);
        room.spectator.disconnectTimer = null;
    }
    room.players.forEach(p => {
        if (p.disconnectTimer) {
            clearTimeout(p.disconnectTimer);
            p.disconnectTimer = null;
        }
    });
}

function destroyRoom(room, closeMsg) {
    if (!room || !rooms.has(room.code)) return;
    clearAllRoomDisconnectTimers(room);
    if (room.tickTimer) {
        clearInterval(room.tickTimer);
        room.tickTimer = null;
    }
    broadcastRoom(room, { type: 'roomClosed', msg: closeMsg || '관전자(방장)가 방을 종료했습니다.' });
    room.spectator = null;
    room.players.clear();
    rooms.delete(room.code);
}

// WebSocket + JSON 하트비트: Cloudflare 100초 유휴 끊김 방지 & 모바일 순간 끊김 50초 여유 허용
const wsHeartbeat = setInterval(() => {
    const now = Date.now();
    wss.clients.forEach(ws => {
        if (now - (ws.lastSeenAt || now) > 50000) {
            try { ws.terminate(); } catch (e) {}
            return;
        }
        try { ws.ping(); } catch (e) {}
    });
}, 20000);

wss.on('close', () => clearInterval(wsHeartbeat));

wss.on('connection', (ws) => {
    ws.lastSeenAt = Date.now();
    ws.on('pong', () => { ws.lastSeenAt = Date.now(); });

    let clientId = nextClientId++;
    let currentRoom = null;
    let isSpectator = false;

    const finalizePlayerRemoval = (room, pid) => {
        if (!room || !rooms.has(room.code)) return;
        const p = room.players.get(pid);
        if (!p || p.ws !== null) return;
        if (p.disconnectTimer) {
            clearTimeout(p.disconnectTimer);
            p.disconnectTimer = null;
        }
        removePlayerFromCurrentAssignment(room, p);
        room.players.delete(pid);
        cleanupEmptyTeams(room);
        broadcastLobby(room);
        broadcastRoom(room, { type: 'toast', tone: 'danger', msg: `${p.nickname}님이 방을 나갔습니다` });
    };

    const handleDisconnect = (immediate = false) => {
        if (!currentRoom) return;
        const room = currentRoom;
        const wasSpectator = isSpectator;
        const cid = clientId;
        currentRoom = null;
        isSpectator = false;

        if (wasSpectator) {
            if (!room.spectator || room.spectator.id !== cid) return;
            // 이미 새 소켓으로 재접속 완료된 경우 구 소켓 close 이벤트 무시
            if (room.spectator.ws && room.spectator.ws !== ws) return;
            room.spectator.ws = null;
            if (room.spectator.disconnectTimer) {
                clearTimeout(room.spectator.disconnectTimer);
                room.spectator.disconnectTimer = null;
            }
            if (immediate) {
                destroyRoom(room, '관전자(방장)가 방을 종료했습니다.');
            } else {
                room.spectator.disconnectTimer = setTimeout(() => {
                    if (room.spectator && room.spectator.id === cid && room.spectator.ws === null) {
                        destroyRoom(room, '관전자 연결이 끊겨 방이 종료되었습니다.');
                    }
                }, RECONNECT_GRACE_MS);
            }
            return;
        }

        const p = room.players.get(cid);
        if (!p) return;
        // 이미 새 소켓으로 재접속 완료된 경우 구 소켓 close 이벤트 무시
        if (p.ws && p.ws !== ws) return;
        p.ws = null;

        // 재접속 대기 중 조작 키가 눌린 채로 고정되지 않도록 즉시 해제
        if (p.teamId) {
            const team = room.teams.get(p.teamId);
            if (team && team.memberInputs[p.id]) {
                team.memberInputs[p.id] = { accel: false, left: false, right: false, reverse: false, jump: false, brake: false };
                recomputeTeamInputs(room, team);
            }
        }

        if (p.disconnectTimer) {
            clearTimeout(p.disconnectTimer);
            p.disconnectTimer = null;
        }

        if (immediate) {
            finalizePlayerRemoval(room, cid);
        } else {
            p.disconnectTimer = setTimeout(() => {
                finalizePlayerRemoval(room, cid);
            }, RECONNECT_GRACE_MS);
        }
    };

    ws.on('close', () => handleDisconnect(false));
    ws.on('error', () => handleDisconnect(false));

    ws.on('message', (rawBuf) => {
        ws.lastSeenAt = Date.now();
        let msg;
        try {
            msg = JSON.parse(String(rawBuf));
        } catch (e) {
            return;
        }
        if (!msg || typeof msg !== 'object') return;

        // 애플리케이션 레벨 하트비트 (Cloudflare 100초 유휴 타임아웃 방지!)
        if (msg.type === 'ping') {
            safeSend(ws, { type: 'pong', t: msg.t || Date.now() });
            return;
        }

        // 자발적 방 나가기 (유예 시간 없이 즉시 정리)
        if (msg.type === 'leaveRoom') {
            handleDisconnect(true);
            return;
        }

        // 끊긴 세션 자동 복구 (원래 방 · 원래 팀 · 원래 좌석 · 관전자 그대로 복귀!)
        if (msg.type === 'resumeSession') {
            const code = String(msg.roomCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            const token = String(msg.reconnectToken || '').trim();
            const room = rooms.get(code);
            if (!room || !token) {
                safeSend(ws, { type: 'sessionExpired', msg: '방이 이미 종료되었거나 세션이 만료되었습니다.' });
                return;
            }
            if (msg.isSpectator) {
                if (!room.spectator || room.spectator.reconnectToken !== token) {
                    safeSend(ws, { type: 'sessionExpired', msg: '관전자 세션이 만료되었습니다.' });
                    return;
                }
                if (room.spectator.disconnectTimer) {
                    clearTimeout(room.spectator.disconnectTimer);
                    room.spectator.disconnectTimer = null;
                }
                room.spectator.ws = ws;
                clientId = room.spectator.id;
                currentRoom = room;
                isSpectator = true;

                safeSend(ws, {
                    type: 'resumed',
                    clientId,
                    roomCode: room.code,
                    isSpectator: true,
                    reconnectToken: token,
                    phase: room.phase,
                    countdownMs: room.phase === 'countdown' ? Math.max(0, room.raceStartedAt - Date.now()) : 0,
                    map: getRoomMap(room),
                    lobby: getLobbySnapshot(room)
                });
                return;
            }

            let found = null;
            for (const p of room.players.values()) {
                if (p.reconnectToken === token) { found = p; break; }
            }
            if (!found) {
                safeSend(ws, { type: 'sessionExpired', msg: '재접속 유예 시간이 지나 방에서 퇴장되었습니다.' });
                return;
            }
            if (found.disconnectTimer) {
                clearTimeout(found.disconnectTimer);
                found.disconnectTimer = null;
            }
            found.ws = ws;
            clientId = found.id;
            currentRoom = room;
            isSpectator = false;

            safeSend(ws, {
                type: 'resumed',
                clientId,
                roomCode: room.code,
                isSpectator: false,
                reconnectToken: token,
                phase: room.phase,
                countdownMs: room.phase === 'countdown' ? Math.max(0, room.raceStartedAt - Date.now()) : 0,
                map: getRoomMap(room),
                lobby: getLobbySnapshot(room)
            });
            return;
        }

        // 1) 관전자(진행자) 방 생성
        if (msg.type === 'createRoom') {
            handleDisconnect(true);
            const code = generateRoomCode();
            const reconnectToken = generateReconnectToken();
            const room = {
                code,
                mapId: 'classic',
                spectator: { id: clientId, ws, reconnectToken, disconnectTimer: null },
                players: new Map(),
                teams: new Map(),
                phase: 'lobby',
                simTime: 0,
                raceStartedAt: 0,
                raceActualStartAt: 0,
                finishCount: 0,
                fallingStars: [],
                saboteurHazards: [],
                giftProjectiles: [],
                nextStarSpawnAt: 0,
                tickTimer: null,
                lastTickAt: Date.now()
            };
            rooms.set(code, room);
            currentRoom = room;
            isSpectator = true;

            safeSend(ws, {
                type: 'joined',
                clientId,
                roomCode: code,
                isSpectator: true,
                reconnectToken,
                map: getRoomMap(room)
            });
            broadcastLobby(room);
            return;
        }

        // 2) 참가자 닉네임 입력 후 방 입장 (자동 4인 팀 분배 / 미달 시 방해꾼)
        if (msg.type === 'joinRoom') {
            const code = String(msg.roomCode || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            const nickname = String(msg.nickname || '').trim().slice(0, 10) || `산타${clientId}`;
            const room = rooms.get(code);
            if (!room) {
                safeSend(ws, { type: 'error', msg: '방을 찾을 수 없습니다 · 방 코드를 다시 확인하세요' });
                return;
            }
            if (room.players.size >= 40) {
                safeSend(ws, { type: 'error', msg: '방 정원(최대 40명)이 가득 찼습니다' });
                return;
            }

            handleDisconnect(true);
            currentRoom = room;
            isSpectator = false;
            const reconnectToken = generateReconnectToken();

            const player = {
                id: clientId,
                ws,
                reconnectToken,
                disconnectTimer: null,
                nickname,
                role: 'saboteur',
                teamId: null,
                seat: null,
                sabotageHits: 0,
                skillCooldowns: { snowball: 0, star: 0, deer: 0 }
            };
            room.players.set(clientId, player);

            // 대기실 상태일 때는 4명 모이면 자동 팀 결성! 게임 중 중도 합류면 방해꾼으로 즉시 투입!
            if (room.phase === 'lobby') {
                tryFormFullTeamsFromSaboteurs(room);
            }

            safeSend(ws, {
                type: 'joined',
                clientId,
                roomCode: code,
                isSpectator: false,
                reconnectToken,
                map: getRoomMap(room)
            });
            broadcastLobby(room);

            // 이미 게임 진행 중 합류했다면 즉시 레이스 화면으로 진입
            if (room.phase === 'playing' || room.phase === 'countdown') {
                safeSend(ws, {
                    type: 'raceStart',
                    countdownMs: room.phase === 'countdown' ? Math.max(0, room.raceStartedAt - Date.now()) : 0,
                    map: getRoomMap(room)
                });
            }
            return;
        }

        if (!currentRoom) return;

        // 3) 관전자 전용 제어 (팀 변경 / 자동 재배정 / 빈 팀 생성 / 게임 시작 / 로비 복귀 / 강제 종료)
        if (isSpectator) {
            if (msg.type === 'movePlayer' && currentRoom.phase === 'lobby') {
                const targetPlayer = currentRoom.players.get(Number(msg.playerId));
                if (!targetPlayer) return;
                if (msg.teamId === 'saboteur' || !msg.teamId) {
                    assignPlayerToTeam(currentRoom, targetPlayer, null, null);
                } else {
                    const tid = Number(msg.teamId);
                    if (tid >= 1 && tid <= 10) {
                        const ok = assignPlayerToTeam(currentRoom, targetPlayer, tid, msg.seat || null);
                        if (!ok) {
                            safeSend(ws, { type: 'toast', tone: 'danger', msg: `${tid}팀은 이미 4명이 가득 찼습니다` });
                            return;
                        }
                    }
                }
                cleanupEmptyTeams(currentRoom);
                broadcastLobby(currentRoom);
            } else if (msg.type === 'selectMap' && currentRoom.phase === 'lobby') {
                const nextId = String(msg.mapId || '');
                if (MAPS[nextId] && currentRoom.mapId !== nextId) {
                    currentRoom.mapId = nextId;
                    const newMap = getRoomMap(currentRoom);
                    broadcastLobby(currentRoom);
                    broadcastRoom(currentRoom, { type: 'mapChanged', mapId: nextId, map: newMap });
                    broadcastRoom(currentRoom, { type: 'toast', tone: 'ok', msg: `맵 변경 · ${newMap.name}` });
                }
            } else if (msg.type === 'autoBalance' && currentRoom.phase === 'lobby') {
                autoDistributeAllPlayers(currentRoom, !!msg.shuffle);
                broadcastLobby(currentRoom);
                broadcastRoom(currentRoom, { type: 'toast', tone: 'ok', msg: '관전자가 4인 기준으로 팀을 자동 편성했습니다!' });
            } else if (msg.type === 'createEmptyTeam' && currentRoom.phase === 'lobby') {
                let tid = 1;
                while (currentRoom.teams.has(tid)) tid++;
                if (tid <= 8) {
                    const t = createTeamObj(tid);
                    t.manualKeep = true;
                    currentRoom.teams.set(tid, t);
                    broadcastLobby(currentRoom);
                }
            } else if (msg.type === 'startRace' && (currentRoom.phase === 'lobby' || currentRoom.phase === 'finished')) {
                startRace(currentRoom);
            } else if (msg.type === 'endRaceNow' && currentRoom.phase === 'playing') {
                const activeTeams = getActiveTeamsSorted(currentRoom);
                const ranked = [...activeTeams].sort((a, b) => {
                    if (a.finished && b.finished) return a.finishTimeMs - b.finishTimeMs;
                    if (a.finished) return -1;
                    if (b.finished) return 1;
                    return b.z - a.z;
                });
                ranked.forEach((t, i) => { t.rank = i + 1; });
                finishRace(currentRoom, ranked);
            } else if (msg.type === 'returnLobby') {
                stopRaceToLobby(currentRoom);
            } else if (msg.type === 'closeRoom') {
                const room = currentRoom;
                currentRoom = null;
                isSpectator = false;
                destroyRoom(room, '관전자가 방을 없앴습니다.');
            }
            return;
        }

        // 4) 참가자 조작 (팀원 운전 입력 / P4 선물 투척 / 방해꾼 장애물 투척)
        const player = currentRoom.players.get(clientId);
        if (!player) return;

        if (msg.type === 'input') {
            if (currentRoom.phase !== 'playing' || player.role !== 'racer' || !player.teamId) return;
            const team = currentRoom.teams.get(player.teamId);
            if (!team || !CTRL_KEYS.includes(msg.ctrl)) return;
            if (!canPlayerControlTeam(team, player.seat, msg.ctrl)) return;

            if (!team.memberInputs[player.id]) {
                team.memberInputs[player.id] = { accel: false, left: false, right: false, reverse: false, jump: false, brake: false };
            }
            const active = !!msg.active;
            const wasActive = !!team.memberInputs[player.id][msg.ctrl];
            team.memberInputs[player.id][msg.ctrl] = active;

            if (active && !wasActive && msg.ctrl === 'jump') {
                if (player.seat === 'P2') team.lastJumpLeftAt = Date.now();
                if (player.seat === 'P3') team.lastJumpRightAt = Date.now();
            }
            recomputeTeamInputs(currentRoom, team);
        } else if (msg.type === 'throwGift') {
            handleTeamGiftThrow(currentRoom, player);
        } else if (msg.type === 'throwObstacle') {
            handleSaboteurThrow(currentRoom, player, msg);
        } else if (msg.type === 'drawStroke' && currentRoom.phase === 'lobby') {
            if (player.role !== 'racer' || !player.teamId) return;
            const team = currentRoom.teams.get(player.teamId);
            const surface = msg.surface === 'face' ? 'face' : (msg.surface === 'car' ? 'car' : null);
            if (!team || !surface) return;
            const color = /^#[0-9a-fA-F]{6}$/.test(String(msg.color || '')) ? String(msg.color) : '#c52233';
            const size = Math.max(2, Math.min(28, Math.round(Number(msg.size) || 6)));
            const clamp01 = (v) => Math.round(Math.max(0, Math.min(1, Number(v) || 0)) * 1000) / 1000;
            const stroke = [clamp01(msg.x0), clamp01(msg.y0), clamp01(msg.x1), clamp01(msg.y1), color, size];
            if (!team.customArt) team.customArt = { face: [], car: [] };
            if (team.customArt[surface].length >= 900) team.customArt[surface].shift();
            team.customArt[surface].push(stroke);
            broadcastRoom(currentRoom, { type: 'teamStroke', teamId: team.id, surface, stroke });
        } else if (msg.type === 'clearArt' && currentRoom.phase === 'lobby') {
            if (player.role !== 'racer' || !player.teamId) return;
            const team = currentRoom.teams.get(player.teamId);
            const surface = msg.surface === 'face' ? 'face' : (msg.surface === 'car' ? 'car' : null);
            if (!team || !surface) return;
            if (!team.customArt) team.customArt = { face: [], car: [] };
            team.customArt[surface] = [];
            broadcastRoom(currentRoom, { type: 'teamArtCleared', teamId: team.id, surface });
        } else if (msg.type === 'setCarColor' && currentRoom.phase === 'lobby') {
            if (player.role !== 'racer' || !player.teamId) return;
            const team = currentRoom.teams.get(player.teamId);
            const rawColor = String(msg.color || '').trim();
            if (!team || !/^#[0-9a-fA-F]{6}$/.test(rawColor)) return;
            team.color = rawColor.toLowerCase();
            team.hex = parseInt(team.color.slice(1), 16);
            broadcastRoom(currentRoom, { type: 'teamColorChanged', teamId: team.id, color: team.color, hex: team.hex });
        }
    });
});

httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[STARLIGHT FALLS] WebSocket Game Server listening on http://0.0.0.0:${PORT}`);
});
