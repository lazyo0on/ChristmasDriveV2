'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = __dirname;
const MAX_TEAMS = 12;
const MAX_PLAYERS = 60;

// =========================================================================
// 1. 공용 맵 설계도 (서버 물리 판정 & 클라이언트 3D 렌더링 100% 일치!)
//    최대 12팀 (출발선 2줄 배치 지원!)
// =========================================================================
const TEAM_PALETTE = [
    { name: '레드 산타', color: '#e85d68', hex: 0xe85d68 },
    { name: '민트 루돌프', color: '#4cc99b', hex: 0x4cc99b },
    { name: '아이스 눈사람', color: '#69c5eb', hex: 0x69c5eb },
    { name: '골드 별요정', color: '#e7be62', hex: 0xe7be62 },
    { name: '바이올렛 엘프', color: '#b07cf7', hex: 0xb07cf7 },
    { name: '코랄 썰매단', color: '#ff8c42', hex: 0xff8c42 },
    { name: '로즈 캔디단', color: '#f472b6', hex: 0xf472b6 },
    { name: '라임 트리단', color: '#84cc16', hex: 0x84cc16 },
    { name: '틸 오로라단', color: '#14b8a6', hex: 0x14b8a6 },
    { name: '사파이어 썰매단', color: '#3b82f6', hex: 0x3b82f6 },
    { name: '앰버 종소리단', color: '#f59e0b', hex: 0xf59e0b },
    { name: '베리 리본단', color: '#ec4899', hex: 0xec4899 }
];

const SEAT_ROLES = ['P1', 'P2', 'P3', 'P4'];
const CTRL_KEYS = ['accel', 'left', 'right', 'reverse', 'jump', 'brake'];

function createDefaultMapConfig() {
    // 5개 구역 · 폴가이즈 8대 장애물 유형 풀코스 (0m -> 338m 결승선, 336~368m 외곽 차단 결승 광장)
    const segments = [
        // 1구역: 출발 광장 & 회전 캔디케인 바 (-8 ~ 54m, 최대 12팀 2줄 출발 지원)
        { id: 'seg_start', zStart: -8, zEnd: 54, halfWidth: 14.5, y: 0, zone: 1, style: 'start' },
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
        { idx: 0, z: 6, label: '출발', zone: 1 },
        { idx: 1, z: 56, label: '2구간', zone: 2 },
        { idx: 2, z: 126, label: '3구간', zone: 3 },
        { idx: 3, z: 196, label: '4구간', zone: 4 },
        { idx: 4, z: 268, label: '5구간', zone: 5 }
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
        name: '눈꽃 장애물',
        theme: 'classic',
        finishZ: 338,
        totalLength: 338,
        starMinZ: 270,
        starMaxZ: 332,
        starTriggerZ: 240,
        finishBounds: { zStart: 336, zMax: 365.5, xMax: 13.5 },
        zones: [
            { num: 1, name: '출발', minZ: 0, maxZ: 54, color: '#1e6b4b' },
            { num: 2, name: '사슴과 선물 벽', minZ: 54, maxZ: 124, color: '#c82333' },
            { num: 3, name: '얼음과 턴테이블', minZ: 124, maxZ: 194, color: '#2b7ea1' },
            { num: 4, name: '끊어진 땅과 종', minZ: 194, maxZ: 266, color: '#b7791f' },
            { num: 5, name: '별똥별 구간', minZ: 266, maxZ: 368, color: '#8f2d56' }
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
        // 1구역: 설산 출발 광장 (-8 ~ 42m, 최대 12팀 2줄 출발 지원)
        { id: 'z_start', zStart: -8, zEnd: 42, xCenter: 0, halfWidth: 14.5, y: 0, zone: 1, style: 'start' },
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
        name: '지그재그 설산',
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

// =========================================================================
// 1-C. 맵 3: 눈사태 급경사 코스 (700m · 1.5배 광폭 42m · 점프로 못 넘는 초대형 구멍!)
// =========================================================================
function createDownhillMapConfig() {
    // 폭 1.5배 확대 (halfWidth 21, 전체 42m) · y = 84m -> 0m (700m) · 구간별 테마 차별화
    const segments = [
        // 1구간: 정상 눈밭 출발 -> 1차 설원 슬로프
        { id: 'dh_start',   zStart: -8,  zEnd: 18,  halfWidth: 21.0, xCenter: 0, y: 84,   yStart: 84,   yEnd: 84,   zone: 1, style: 'start' },
        { id: 'dh_slope1',  zStart: 18,  zEnd: 136, halfWidth: 21.0, xCenter: 0, y: 75,   yStart: 84,   yEnd: 66,   zone: 1, style: 'start' },

        // 2구간: 얼음 터널 빙판 슬로프
        { id: 'dh_flat1',   zStart: 136, zEnd: 148, halfWidth: 21.0, xCenter: 0, y: 66,   yStart: 66,   yEnd: 66,   zone: 2, style: 'ice' },
        { id: 'dh_slope2',  zStart: 148, zEnd: 286, halfWidth: 21.0, xCenter: 0, y: 56,   yStart: 66,   yEnd: 46,   zone: 2, style: 'ice' },

        // 3구간: 절벽 계단 다리 존
        { id: 'dh_ledgeA',  zStart: 286, zEnd: 334, halfWidth: 20.5, xCenter: 0, y: 43.5, yStart: 46,   yEnd: 41,   zone: 3, style: 'gap' },
        { id: 'dh_ledgeB',  zStart: 341, zEnd: 386, halfWidth: 20.5, xCenter: 0, y: 34.5, yStart: 37,   yEnd: 32,   zone: 3, style: 'gap' },
        { id: 'dh_ledgeC',  zStart: 393, zEnd: 438, halfWidth: 20.5, xCenter: 0, y: 27.2, yStart: 28.5, yEnd: 26,   zone: 3, style: 'gap' },

        // 4구간: 노을빛 산골 마을 슬로프
        { id: 'dh_flat3',   zStart: 438, zEnd: 450, halfWidth: 21.0, xCenter: 0, y: 26,   yStart: 26,   yEnd: 26,   zone: 4, style: 'star' },
        { id: 'dh_slope4',  zStart: 450, zEnd: 596, halfWidth: 21.0, xCenter: 0, y: 16,   yStart: 26,   yEnd: 6,    zone: 4, style: 'star' },

        // 5구간: 크리스마스 광장 진입 & 결승 (700m)
        { id: 'dh_flat4',   zStart: 596, zEnd: 608, halfWidth: 21.0, xCenter: 0, y: 6,    yStart: 6,    yEnd: 6,    zone: 5, style: 'deer' },
        { id: 'dh_slope5',  zStart: 608, zEnd: 698, halfWidth: 20.5, xCenter: 0, y: 3,    yStart: 6,    yEnd: 0,    zone: 5, style: 'deer' },
        { id: 'dh_finish',  zStart: 698, zEnd: 732, halfWidth: 21.0, xCenter: 0, y: 0,    yStart: 0,    yEnd: 0,    zone: 5, style: 'finish' }
    ];

    // 일반 넓은 구멍 + 앞뒤 길이가 28~32m에 달해 점프로는 절대 넘을 수 없는 초대형 페이크 구멍들!
    const holes = [
        // 1구간: 중앙 넓은 구멍 -> 좌/우 30m 초대형 점프불가 구멍!
        { x: 0.0,   z: 36,  halfW: 11.5, halfL: 6.5 },
        { x: -7.5,  z: 70,  halfW: 12.5, halfL: 15.0 },
        { x: 7.5,   z: 112, halfW: 12.5, halfL: 15.0 },
        // 2구간: 양옆 구멍(중앙 통과) -> 중앙 32m 초대형 구멍 -> 좌/우 교차 초대형 구멍
        { x: -13.0, z: 166, halfW: 7.2,  halfL: 7.0 },
        { x: 13.0,  z: 166, halfW: 7.2,  halfL: 7.0 },
        { x: 0.0,   z: 204, halfW: 13.0, halfL: 15.5 },
        { x: -7.0,  z: 244, halfW: 12.5, halfL: 14.5 },
        { x: 8.0,   z: 272, halfW: 11.5, halfL: 9.0 },
        // 3구간 계단 절벽 착지 구멍
        { x: 0.0,   z: 312, halfW: 12.0, halfL: 11.0 },
        { x: -7.0,  z: 364, halfW: 12.0, halfL: 13.5 },
        { x: 0.0,   z: 416, halfW: 12.5, halfL: 14.5 },
        // 4구간 고속 초대형 구멍 지그재그
        { x: -13.0, z: 468, halfW: 7.4,  halfL: 7.5 },
        { x: 13.0,  z: 468, halfW: 7.4,  halfL: 7.5 },
        { x: 0.0,   z: 504, halfW: 13.0, halfL: 15.5 },
        { x: 7.5,   z: 546, halfW: 12.5, halfL: 15.0 },
        { x: -7.5,  z: 578, halfW: 12.0, halfL: 11.0 },
        // 5구간: 큰 구멍 2곳
        { x: -7.0,  z: 630, halfW: 12.5, halfL: 15.0 },
        { x: 7.0,   z: 672, halfW: 12.5, halfL: 15.0 }
    ];

    // 큰 구멍 한가운데 지름길 부스터 발판 (실력이 있다면 연속 점프로 가로질러 가속 돌파!)
    const holePads = [
        { x: -7.5, z: 70,  halfW: 2.6, halfL: 3.6, boost: 23.5 },
        { x: 7.5,  z: 112, halfW: 2.6, halfL: 3.6, boost: 23.5 },
        { x: 0.0,  z: 204, halfW: 2.6, halfL: 3.6, boost: 24.0 },
        { x: -7.0, z: 244, halfW: 2.6, halfL: 3.6, boost: 24.0 },
        { x: -7.0, z: 364, halfW: 2.6, halfL: 3.4, boost: 23.0 },
        { x: 0.0,  z: 416, halfW: 2.6, halfL: 3.6, boost: 23.5 },
        { x: 0.0,  z: 504, halfW: 2.6, halfL: 3.6, boost: 24.5 },
        { x: 7.5,  z: 546, halfW: 2.6, halfL: 3.6, boost: 24.5 },
        { x: -7.0, z: 630, halfW: 2.6, halfL: 3.6, boost: 24.5 },
        { x: 7.0,  z: 672, halfW: 2.6, halfL: 3.6, boost: 25.0 }
    ];

    // 위에서 경사를 타고 굴러 내려오는 거대 눈덩이 (눈사태!)
    const snowballs = [
        { x: 11.5,  zStart: 22,  zEnd: 134, speed: 15.5, radius: 2.15, count: 2, phase: 0.0, swayAmp: 2.4, swayFreq: 1.4 },
        { x: -12.0, zStart: 24,  zEnd: 134, speed: 16.5, radius: 2.25, count: 2, phase: 1.7, swayAmp: 2.2, swayFreq: 1.2 },
        { x: 13.5,  zStart: 152, zEnd: 282, speed: 17.0, radius: 2.35, count: 2, phase: 0.8, swayAmp: 2.6, swayFreq: 1.3 },
        { x: -13.5, zStart: 152, zEnd: 282, speed: 16.0, radius: 2.2,  count: 2, phase: 2.4, swayAmp: 2.4, swayFreq: 1.5 },
        { x: -11.5, zStart: 454, zEnd: 592, speed: 18.0, radius: 2.4,  count: 2, phase: 0.5, swayAmp: 2.8, swayFreq: 1.4 },
        { x: 12.0,  zStart: 454, zEnd: 592, speed: 18.5, radius: 2.35, count: 2, phase: 2.1, swayAmp: 2.6, swayFreq: 1.3 },
        { x: 0.0,   zStart: 610, zEnd: 694, speed: 17.5, radius: 2.3,  count: 2, phase: 1.1, swayAmp: 4.5, swayFreq: 1.6 }
    ];

    // 2구간 얼음 터널 & 4구간 노을 전구 아치 구간 정의
    const iceTunnels = [
        { zStart: 150, zEnd: 186 },
        { zStart: 226, zEnd: 262 }
    ];

    const checkpoints = [
        { idx: 0, z: 6,   x: 0, y: 84,   fallY: 60, label: '출발', zone: 1 },
        { idx: 1, z: 141, x: 0, y: 66,   fallY: 38, label: '2구간', zone: 2 },
        { idx: 2, z: 292, x: 0, y: 45.4, fallY: 18, label: '3구간', zone: 3 },
        { idx: 3, z: 443, x: 0, y: 26,   fallY: -2, label: '4구간', zone: 4 },
        { idx: 4, z: 601, x: 0, y: 6,    fallY: -9, label: '5구간', zone: 5 }
    ];

    const brakeSigns = [];

    const sweepers = [
        { x: 0.0, z: 590, y: 6.8, radius: 8.5, speed: 1.45, dir: 1, phase: 0.4, beamY: 0.95 }
    ];

    const deerLanes = [
        { z: 182, y: 61.1, dir: 1,  speed: 11.5, count: 3, span: 40, phase: 0.3 },
        { z: 224, y: 55.0, dir: -1, speed: 12.2, count: 3, span: 40, phase: 1.7 },
        { z: 526, y: 15.6, dir: 1,  speed: 12.8, count: 3, span: 40, phase: 0.8 }
    ];

    const pendulums = [
        { xCenter: 0, z: 484, y: 21.3, pivotY: 32.3, length: 9.2, maxAngle: 0.92, speed: 1.85, phase: 0.2, bobRadius: 1.65, halfSpan: 19.5 }
    ];

    const jumpPads = [];
    const boostPads = [];
    const iceSpikes = [];
    const pillars = [];
    const pushers = [];
    const turntables = [];

    return {
        id: 'downhill',
        name: '눈사태 내리막',
        theme: 'downhill',
        finishZ: 700,
        totalLength: 700,
        starMinZ: 560,
        starMaxZ: 688,
        starTriggerZ: 520,
        finishBounds: { zStart: 698, zMax: 729.5, xMax: 19.5 },
        zones: [
            { num: 1, name: '1구간', minZ: 0,   maxZ: 136, color: '#227199' },
            { num: 2, name: '2구간', minZ: 136, maxZ: 286, color: '#1e6b4b' },
            { num: 3, name: '3구간', minZ: 286, maxZ: 438, color: '#c52233' },
            { num: 4, name: '4구간', minZ: 438, maxZ: 596, color: '#b87c1e' },
            { num: 5, name: '5구간', minZ: 596, maxZ: 732, color: '#8a2c48' }
        ],
        segments,
        holes,
        holePads,
        snowballs,
        iceTunnels,
        brakeSigns,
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

// =========================================================================
// 1-D. 맵 4: 크리스마스 숲 미로 (아담한 5x7 미궁 · 높은 풀숲 벽 · 1인칭 주행!)
// =========================================================================
function buildChristmasMazeLayout(cols = 5, rows = 7, seed = 55555) {
    let s = seed >>> 0;
    const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    const H = rows * 2 + 1;
    const W = cols * 2 + 1;
    const g = Array.from({ length: H }, () => Array(W).fill('#'));
    const vis = Array.from({ length: rows }, () => Array(cols).fill(false));
    const startCol = Math.floor(cols / 2);
    const stack = [[0, startCol]];
    vis[0][startCol] = true;
    g[1][startCol * 2 + 1] = '.';

    while (stack.length) {
        const [r, c] = stack[stack.length - 1];
        const nbrs = [];
        const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (let i = 0; i < dirs.length; i++) {
            const nr = r + dirs[i][0], nc = c + dirs[i][1];
            if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && !vis[nr][nc]) {
                nbrs.push([nr, nc, dirs[i][0], dirs[i][1]]);
            }
        }
        if (!nbrs.length) { stack.pop(); continue; }
        const pick = nbrs[Math.floor(rnd() * nbrs.length)];
        vis[pick[0]][pick[1]] = true;
        g[r * 2 + 1 + pick[2]][c * 2 + 1 + pick[3]] = '.';
        g[pick[0] * 2 + 1][pick[1] * 2 + 1] = '.';
        stack.push([pick[0], pick[1]]);
    }

    const midC = startCol * 2 + 1;
    g[0][midC] = '.';
    g[H - 1][midC] = '.';

    // 보조 갈림길 1곳만 열어 추월 변수를 주되 막힌 길 4곳 유지!
    let opened = 0;
    for (let tries = 0; tries < 60 && opened < 1; tries++) {
        const r = 1 + Math.floor(rnd() * (rows - 2));
        const c = 1 + Math.floor(rnd() * (cols - 2));
        const horiz = rnd() < 0.5;
        const wr = r * 2 + 1 + (horiz ? 0 : 1);
        const wc = c * 2 + 1 + (horiz ? 1 : 0);
        if (g[wr][wc] === '#') { g[wr][wc] = '.'; opened++; }
    }

    // 좁고 컴팩트한 미로 규격: 벽 두께 2.2m, 통로 폭 7.6m (전체 폭 51.2m, 길이 70.8m)
    const wallT = 2.2;
    const pathW = 7.6;
    const totalX = cols * pathW + (cols + 1) * wallT; // 51.2m
    const xEdges = [0];
    for (let c = 0; c < W; c++) xEdges.push(xEdges[c] + (c % 2 === 0 ? wallT : pathW));
    const xOffset = -totalX / 2;

    const zStartBase = 16.0;
    const zEdges = [zStartBase];
    for (let r = 0; r < H; r++) zEdges.push(zEdges[r] + (r % 2 === 0 ? wallT : pathW));
    const zEndMaze = zEdges[H]; // 86.8m

    // 점프로 넘을 수 없도록 높은 상록수 벽 (내부 6.8m, 외곽 7.6m!)
    const mazeWalls = [];
    for (let r = 0; r < H; r++) {
        let c = 0;
        while (c < W) {
            if (g[r][c] !== '#') { c++; continue; }
            const c0 = c;
            while (c < W && g[r][c] === '#') c++;
            const c1 = c;
            const x0 = xOffset + xEdges[c0];
            const x1 = xOffset + xEdges[c1];
            const z0 = zEdges[r];
            const z1 = zEdges[r + 1];
            const isPerim = (r === 0 || r === H - 1 || c0 === 0 || c1 === W);
            mazeWalls.push({
                x: Math.round(((x0 + x1) / 2) * 100) / 100,
                z: Math.round(((z0 + z1) / 2) * 100) / 100,
                halfW: Math.round(((x1 - x0) / 2) * 100) / 100,
                halfL: Math.round(((z1 - z0) / 2) * 100) / 100,
                height: isPerim ? 7.6 : 6.8,
                isPerimeter: isPerim
            });
        }
    }

    // 출발 공터 좌우·뒤쪽 높은 풀숲 울타리 벽
    mazeWalls.push(
        { x: -19.5, z: 3.0,   halfW: 1.5, halfL: 14.5, height: 7.6, isPerimeter: true },
        { x: 19.5,  z: 3.0,   halfW: 1.5, halfL: 14.5, height: 7.6, isPerimeter: true },
        { x: 0.0,   z: -10.5, halfW: 21.0, halfL: 1.5, height: 7.6, isPerimeter: true }
    );

    return { mazeWalls, halfTotalX: totalX / 2, zStartBase, zEndMaze };
}

function createMazeMapConfig() {
    const { mazeWalls, halfTotalX, zStartBase, zEndMaze } = buildChristmasMazeLayout(5, 7, 55555);
    const finishZ = Math.round(zEndMaze + 4); // 91m
    const segments = [
        { id: 'mz_start',  zStart: -10,        zEnd: zStartBase + 1, halfWidth: 18.5, xCenter: 0, y: 0, zone: 1, style: 'start' },
        { id: 'mz_body',   zStart: zStartBase, zEnd: zEndMaze + 1,   halfWidth: halfTotalX + 1.2, xCenter: 0, y: 0, zone: 2, style: 'deer' },
        { id: 'mz_finish', zStart: zEndMaze,   zEnd: finishZ + 30,   halfWidth: 18.5, xCenter: 0, y: 0, zone: 5, style: 'finish' }
    ];

    const checkpoints = [
        { idx: 0, z: 6, x: 0, y: 0, label: '숲 입구', zone: 1 }
    ];

    return {
        id: 'maze',
        name: '숲 미로',
        theme: 'maze',
        noJump: false,
        finishZ,
        totalLength: finishZ,
        starMinZ: 9999,
        starMaxZ: 9999,
        starTriggerZ: 9999,
        finishBounds: { zStart: zEndMaze + 1, zMax: finishZ + 27.5, xMax: 16.5 },
        zones: [
            { num: 1, name: '숲 입구', minZ: 0,  maxZ: 24,  color: '#1d6346' },
            { num: 2, name: '앞 미로', minZ: 24, maxZ: 48,  color: '#2d7a54' },
            { num: 3, name: '숲길', minZ: 48, maxZ: 70,  color: '#b87c1e' },
            { num: 4, name: '뒷 미로', minZ: 70, maxZ: 88,  color: '#c52233' },
            { num: 5, name: '결승', minZ: 88, maxZ: 125, color: '#1d6346' }
        ],
        segments,
        mazeWalls,
        holes: [],
        brakeSigns: [],
        checkpoints,
        jumpPads: [],
        boostPads: [],
        deerLanes: [],
        iceSpikes: [],
        pillars: [],
        sweepers: [],
        pushers: [],
        turntables: [],
        pendulums: []
    };
}

const MAPS = {
    classic: createDefaultMapConfig(),
    zigzag: createZigZagMapConfig(),
    downhill: createDownhillMapConfig(),
    maze: createMazeMapConfig()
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
        // 빈 팀 번호 찾기 (1..MAX_TEAMS)
        let newTeamId = 1;
        while (room.teams.has(newTeamId) && getTeamMemberCount(room.teams.get(newTeamId)) > 0) {
            newTeamId++;
        }
        if (newTeamId > MAX_TEAMS) break;
        const squad = saboteurs.splice(0, 4);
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

    const fullTeamCount = Math.min(MAX_TEAMS, Math.floor(list.length / 4));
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
            members[r] = p ? { id: p.id, nickname: p.nickname, online: !!(p.ws && p.ws.readyState === 1) } : null;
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
            online: !!(p.ws && p.ws.readyState === 1),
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
// 3. 역할별 권한 검사 & 팀 입력 합산 (빈 좌석 · 연결 끊긴 좌석 공용 대행 지원)
// =========================================================================
function isSeatOnline(room, team, role) {
    const cid = team.members[role];
    if (!cid) return false;
    const p = room && room.players ? room.players.get(cid) : null;
    return !!(p && p.ws && p.ws.readyState === 1);
}

function canPlayerControlTeam(room, team, seat, ctrl) {
    if (!seat) return false;
    if (ctrl === 'accel') return seat === 'P1' || !isSeatOnline(room, team, 'P1');
    if (ctrl === 'left') return seat === 'P2' || !isSeatOnline(room, team, 'P2');
    if (ctrl === 'right') return seat === 'P3' || !isSeatOnline(room, team, 'P3');
    if (ctrl === 'reverse') return seat === 'P4' || !isSeatOnline(room, team, 'P4');
    if (ctrl === 'brake') return seat === 'P4' || !isSeatOnline(room, team, 'P4');
    if (ctrl === 'gift') return seat === 'P4' || !isSeatOnline(room, team, 'P4');
    if (ctrl === 'jump') {
        if (seat === 'P2' || seat === 'P3') return true;
        if (!isSeatOnline(room, team, 'P2') && !isSeatOnline(room, team, 'P3')) return true;
        return false;
    }
    return false;
}

function recomputeTeamInputs(room, team) {
    CTRL_KEYS.forEach(k => { team.inputs[k] = false; });
    for (const [cidStr, inp] of Object.entries(team.memberInputs)) {
        const p = room.players.get(Number(cidStr));
        if (!p || p.teamId !== team.id || !p.ws || p.ws.readyState !== 1) continue;
        CTRL_KEYS.forEach(k => {
            if (inp[k] && canPlayerControlTeam(room, team, p.seat, k)) {
                team.inputs[k] = true;
            }
        });
    }
}

// =========================================================================
// 4. 서버 권위 물리 엔진 (25Hz 시뮬레이션: 40ms 고정 스텝)
// =========================================================================
function getSegmentSurfaceY(seg, z) {
    const y0 = (typeof seg.yStart === 'number') ? seg.yStart : (seg.y || 0);
    const y1 = (typeof seg.yEnd === 'number') ? seg.yEnd : (seg.y || 0);
    const span = Math.max(0.001, seg.zEnd - seg.zStart);
    const t = Math.max(0, Math.min(1, (z - seg.zStart) / span));
    return { y: y0 + (y1 - y0) * t, slope: (y1 - y0) / span };
}

function getGroundInfo(mapCfg, x, z) {
    const segs = mapCfg.segments;
    // 큰 구멍 안 지름길 발판(holePads) 위라면 구멍 판정보다 우선 착지 허용!
    const holePads = mapCfg.holePads;
    let onHolePad = false;
    if (holePads && holePads.length > 0) {
        for (let i = 0; i < holePads.length; i++) {
            const p = holePads[i];
            if (Math.abs(x - p.x) <= p.halfW && Math.abs(z - p.z) <= p.halfL) {
                onHolePad = true;
                break;
            }
        }
    }
    const holes = mapCfg.holes;
    if (!onHolePad && holes && holes.length > 0) {
        for (let i = 0; i < holes.length; i++) {
            const h = holes[i];
            if (Math.abs(x - h.x) < (h.halfW - 0.35) && Math.abs(z - h.z) < (h.halfL - 0.35)) {
                return null;
            }
        }
    }
    for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const xc = s.xCenter || 0;
        if (z >= s.zStart && z <= s.zEnd && Math.abs(x - xc) <= s.halfWidth) {
            return getSegmentSurfaceY(s, z);
        }
    }
    return null;
}

function isOnGround(mapCfg, x, z) {
    const g = getGroundInfo(mapCfg, x, z);
    return g ? g.y : null;
}

function getActiveTeamsSorted(room) {
    return Array.from(room.teams.values())
        .filter(t => getTeamMemberCount(t) > 0)
        .sort((a, b) => a.id - b.id);
}

function placeTeamAtCheckpoint(mapCfg, team, cpIdx, laneIdx, totalTeams) {
    const cp = mapCfg.checkpoints[cpIdx] || mapCfg.checkpoints[0];
    const baseX = cp.x || 0;
    let startX = baseX;
    let startZ = cp.z;

    // 7~12팀 출발선(cpIdx === 0)은 2줄 그리드 배치! (앞줄 최대 6팀 + 뒷줄 최대 6팀)
    if (cpIdx === 0 && totalTeams > 6) {
        const frontCount = Math.ceil(totalTeams / 2);
        const row = laneIdx < frontCount ? 0 : 1;
        const col = row === 0 ? laneIdx : (laneIdx - frontCount);
        const colsInRow = row === 0 ? frontCount : (totalTeams - frontCount);
        const spacing = Math.min(3.8, 22 / Math.max(1, colsInRow));
        startX = baseX - ((colsInRow - 1) * spacing) / 2 + col * spacing;
        startZ = row === 0 ? (cp.z + 2.6) : (cp.z - 3.6);
    } else {
        const spacing = Math.min(3.4, 19 / Math.max(1, totalTeams));
        startX = baseX - ((totalTeams - 1) * spacing) / 2 + laneIdx * spacing;
    }

    const gY = isOnGround(mapCfg, startX, startZ);
    team.x = startX;
    team.y = (gY !== null ? gY : (cp.y || 0)) + 0.7;
    team.z = startZ;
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
    // 경기 종료 후 대기실 복귀 시 끝까지 미접속 상태인 유령 플레이어 자동 정리
    for (const [pid, p] of Array.from(room.players.entries())) {
        if (!p.ws || p.ws.readyState !== 1) {
            if (p.disconnectTimer) {
                clearTimeout(p.disconnectTimer);
                p.disconnectTimer = null;
            }
            removePlayerFromCurrentAssignment(room, p);
            room.players.delete(pid);
        }
    }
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
    const mapCfg = getRoomMap(room);
    const maxX = mapCfg.theme === 'maze' ? 24 : (mapCfg.theme === 'downhill' ? 19 : 13);
    const tx = Math.max(-maxX, Math.min(maxX, Number(msg.x) || 0));
    const tz = Math.max(18, Math.min((mapCfg.finishZ || 338) - 6, Number(msg.z) || 40));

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
    if (!canPlayerControlTeam(room, team, player.seat, 'gift')) return;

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
            room.lastStateSentAt = now;
            broadcastRoom(room, { type: 'event', event: 'go' });
            sendStateSnapshot(room, 0);
            return;
        }
        // 카운트다운 중에는 200ms(5Hz) 간격으로만 전송 (트래픽 절감)
        if (!room.lastStateSentAt || now - room.lastStateSentAt >= 200) {
            room.lastStateSentAt = now;
            sendStateSnapshot(room, Math.max(0, remain));
        }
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

        const curGround = team.grounded ? getGroundInfo(mapCfg, team.x, team.z) : null;
        const slope = curGround ? curGround.slope : 0;
        const isDownhillMap = mapCfg.theme === 'downhill';
        const maxFwd = isDownhillMap ? 26.0 : 13.8;
        const maxRev = isDownhillMap ? -9.5 : -6.5;

        if (isBraking) {
            team.throttleCharge = Math.max(0, team.throttleCharge - dt * 4.0);
            team.reverseCharge = Math.max(0, team.reverseCharge - dt * 3.5);
            team.forwardSpeed *= Math.pow(isDownhillMap ? 0.015 : 0.03, dt);
            if (Math.abs(team.forwardSpeed) < 0.2) team.forwardSpeed = 0;
        } else {
            if (inp.accel) team.throttleCharge = Math.min(1, team.throttleCharge + dt * 0.65);
            else team.throttleCharge = Math.max(0, team.throttleCharge - dt * 1.6);

            if (inp.reverse) team.reverseCharge = Math.min(1, team.reverseCharge + dt * 0.85);
            else team.reverseCharge = Math.max(0, team.reverseCharge - dt * 1.8);

            if (inp.accel) {
                team.forwardSpeed += (3.2 + 16.5 * Math.pow(team.throttleCharge, 1.45)) * dt;
            }
            if (inp.reverse) {
                const revPower = isDownhillMap
                    ? (13.5 + 17.5 * Math.pow(team.reverseCharge, 1.2))
                    : (2.5 + 11.5 * Math.pow(team.reverseCharge, 1.4));
                team.forwardSpeed -= revPower * dt;
            }
            // 내리막 경사 중력 가속! (브레이크/후진을 안 밟으면 점점 빨라져 구멍·절벽으로 날아감!)
            if (team.grounded && slope < -0.02) {
                const downhillAccel = Math.abs(slope) * 46.0 * Math.max(0.25, fwdZ);
                team.forwardSpeed += downhillAccel * dt;
            } else if (!inp.accel && !inp.reverse) {
                team.forwardSpeed *= Math.pow(isDownhillMap ? 0.55 : 0.22, dt);
                if (Math.abs(team.forwardSpeed) < 0.08) team.forwardSpeed = 0;
            }
        }
        team.forwardSpeed = Math.max(maxRev, Math.min(maxFwd, team.forwardSpeed));

        // 점프 (미로 맵 등 순수 주행 코스에서는 비활성화, 그 외 코요테 타임 150ms + 합동 슈퍼 점프!)
        const canJump = !mapCfg.noJump && (team.grounded || (now - team.lastGroundedAt < 150));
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

        // 출발선 뒤쪽 벽 제한 (2줄 출발 시 뒷줄 여유 확보)
        if (team.z < -6.5) { team.z = -6.5; if (team.forwardSpeed < 0) team.forwardSpeed = 0; }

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

        // 골든 스피드 부스터 발판 (맵 2 터보 가속 & 맵 3 큰 구멍 중앙 지름길 발판 부스트!)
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
        if (team.grounded && (mapCfg.holePads || []).length > 0) {
            for (let i = 0; i < mapCfg.holePads.length; i++) {
                const hp = mapCfg.holePads[i];
                if (hp.boost && Math.abs(team.x - hp.x) <= hp.halfW && Math.abs(team.z - hp.z) <= hp.halfL) {
                    if (team.forwardSpeed < hp.boost - 1.5) {
                        team.forwardSpeed = hp.boost;
                        broadcastRoom(room, { type: 'event', event: 'boost', teamId: team.id, x: hp.x, y: team.y, z: hp.z });
                    } else {
                        team.forwardSpeed = Math.max(team.forwardSpeed, hp.boost);
                    }
                    break;
                }
            }
        }

        // 굴러 내려오는 거대 눈덩이 충돌 판정 (맵 3 눈사태!)
        if ((mapCfg.snowballs || []).length > 0) {
            for (let i = 0; i < mapCfg.snowballs.length; i++) {
                const lane = mapCfg.snowballs[i];
                const spanZ = lane.zEnd - lane.zStart;
                for (let b = 0; b < (lane.count || 1); b++) {
                    const prog = ((simT * lane.speed + lane.phase * 12 + (b * spanZ / (lane.count || 1))) % spanZ);
                    const bz = lane.zStart + prog;
                    if (Math.abs(team.z - bz) > lane.radius + 2.2) continue;
                    const bx = lane.x + Math.sin(simT * (lane.swayFreq || 1.3) + lane.phase + b * 2.1) * (lane.swayAmp || 0);
                    const seg = mapCfg.segments.find(s => bz >= s.zStart && bz <= s.zEnd);
                    const groundY = seg ? getSegmentSurfaceY(seg, bz).y : 0;
                    const bounce = Math.abs(Math.sin(simT * 5.2 + lane.phase + b * 1.9)) * 0.85;
                    const by = groundY + lane.radius + bounce;
                    if (Math.hypot(team.x - bx, team.z - bz) < lane.radius + 1.05 && Math.abs(team.y - by) < lane.radius + 1.35) {
                        applyTeamKnockback(room, team, bx, bz, 12.2, 7.6, '눈덩이 충돌');
                        break;
                    }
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
            const swY = sw.y || 0;
            if (hubD < 1.95 && hubD > 0.01 && Math.abs(team.y - swY) < 3.0) {
                const push = 1.95 - hubD;
                team.x += ((team.x - sw.x) / hubD) * push;
                team.z += ((team.z - sw.z) / hubD) * push;
                team.forwardSpeed *= 0.6;
            }
            if (team.y < swY + 2.2 && team.y > swY - 0.6) {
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
            const ly = lane.y || 0;
            if (Math.abs(team.z - lane.z) > 2.2 || team.y > ly + 2.6 || team.y < ly - 0.8) continue;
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

        // 크리스마스 숲 미로 풀숲 벽 충돌 판정 (높이 무관 완전 차단 -> 순수 주행으로만 통과!)
        if ((mapCfg.mazeWalls || []).length > 0) {
            const carR = 1.25;
            for (let pass = 0; pass < 2; pass++) {
                for (let i = 0; i < mapCfg.mazeWalls.length; i++) {
                    const w = mapCfg.mazeWalls[i];
                    const closestX = Math.max(w.x - w.halfW, Math.min(team.x, w.x + w.halfW));
                    const closestZ = Math.max(w.z - w.halfL, Math.min(team.z, w.z + w.halfL));
                    const dx = team.x - closestX;
                    const dz = team.z - closestZ;
                    const distSq = dx * dx + dz * dz;
                    if (distSq < carR * carR) {
                        if (distSq > 0.0001) {
                            const dist = Math.sqrt(distSq);
                            const push = carR - dist;
                            team.x += (dx / dist) * push;
                            team.z += (dz / dist) * push;
                        } else {
                            const penX = (w.halfW + carR) - Math.abs(team.x - w.x);
                            const penZ = (w.halfL + carR) - Math.abs(team.z - w.z);
                            if (penX < penZ) team.x += (team.x >= w.x ? 1 : -1) * penX;
                            else team.z += (team.z >= w.z ? 1 : -1) * penZ;
                        }
                        team.forwardSpeed *= 0.72;
                        team.knockbackX *= 0.4;
                        team.knockbackZ *= 0.4;
                    }
                }
            }
        }

        // 중력 & 지면 착지 (끊어진 땅 · 내리막 경사 · 구멍 판정!)
        const wasGrounded = team.grounded;
        team.vy -= 25.0 * dt;
        team.y += team.vy * dt;

        const gInfo = getGroundInfo(mapCfg, team.x, team.z);
        const gY = gInfo ? gInfo.y : null;
        const wheelOffset = 0.7;
        const slopeSnap = (wasGrounded && gInfo && gInfo.slope < -0.02) ? 0.95 : 0.28;
        if (gY !== null && team.vy <= 0.6 && team.y <= gY + wheelOffset + slopeSnap && team.y >= gY - 0.85) {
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

        // 추락 복귀 (끊어진 땅 · 구멍 · 코스 밖 낙하!)
        const curCp = mapCfg.checkpoints[team.checkpointIdx] || mapCfg.checkpoints[0];
        const fallFloor = (typeof curCp.fallY === 'number') ? curCp.fallY : -5.2;
        if (team.y < fallFloor) {
            team.falls++;
            placeTeamAtCheckpoint(mapCfg, team, team.checkpointIdx, tIdx, activeTeams.length);
            broadcastRoom(room, {
                type: 'event',
                event: 'fall',
                teamId: team.id,
                label: curCp.label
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

    // 물리는 25Hz(40ms) 유지, 네트워크 상태 브로드캐스트는 ~15Hz(66ms)로 스로틀링 (트래픽 약 40% 절감)
    if (!room.lastStateSentAt || now - room.lastStateSentAt >= 66) {
        room.lastStateSentAt = now;
        sendStateSnapshot(room, 0);
    }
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
    const r1 = (n) => Math.round(n * 10) / 10;
    const activeTeams = getActiveTeamsSorted(room);
    const nowTs = Date.now();
    const teamsPayload = activeTeams.map(t => {
        const obj = {
            id: t.id,
            x: r2(t.x), y: r2(t.y), z: r2(t.z),
            vx: r1(t.vx), vy: r1(t.vy), vz: r1(t.vz),
            yaw: r2(t.yaw),
            spd: r1(t.forwardSpeed),
            str: r2(t.steerAngle),
            cp: t.checkpointIdx,
            rk: t.rank
        };
        if (t.finished) {
            obj.fin = 1;
            obj.ft = t.finishTimeMs;
        }
        const gcd = Math.max(0, Math.round(((t.giftCooldownUntil || 0) - nowTs) / 100) * 100);
        if (gcd > 0) obj.gcd = gcd;
        const inp = [
            t.inputs.accel ? 1 : 0,
            t.inputs.left ? 1 : 0,
            t.inputs.right ? 1 : 0,
            t.inputs.reverse ? 1 : 0,
            t.inputs.jump ? 1 : 0,
            t.inputs.brake ? 1 : 0
        ];
        if (inp[0] || inp[1] || inp[2] || inp[3] || inp[4] || inp[5]) obj.inp = inp;
        return obj;
    });

    const starsPayload = room.fallingStars.map(s => {
        const o = { id: s.id, x: r1(s.x), z: r1(s.z), st: r2(s.spawnT), it: r2(s.impactT), r: s.radius };
        if (s.impacted) o.imp = 1;
        if (s.attackerName) o.by = s.attackerName;
        return o;
    });

    const hazardsPayload = room.saboteurHazards.map(h => {
        const o = { id: h.id, k: h.kind, x: r2(h.x), z: r1(h.z), st: r2(h.spawnT), r: h.radius };
        if (h.dir) o.dir = h.dir;
        if (h.impactT) o.it = r2(h.impactT);
        if (h.attackerName) o.by = h.attackerName;
        return o;
    });

    const giftsPayload = (room.giftProjectiles || []).map(g => ({
        id: g.id, x: r2(g.x), y: r2(g.y), z: r2(g.z), tid: g.ownerTeamId, col: g.color
    }));

    const packet = {
        type: 'state',
        phase: room.phase,
        t: r2(room.simTime),
        teams: teamsPayload,
        stars: starsPayload,
        hazards: hazardsPayload
    };
    if (countdownMs > 0) packet.cd = countdownMs;
    if (giftsPayload.length > 0) packet.gifts = giftsPayload;

    broadcastRoom(room, packet);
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

// 정적 파일(index.html) 사전 압축 캐시 (Brotli + Gzip + ETag -> HTTP 트래픽 약 80% 절감!)
const staticCache = new Map();
function loadStaticAsset(reqFile) {
    if (staticCache.has(reqFile)) return staticCache.get(reqFile);
    const fullPath = path.join(PUBLIC_DIR, reqFile.slice(1));
    if (!fs.existsSync(fullPath)) return null;
    const raw = fs.readFileSync(fullPath);
    const ext = path.extname(fullPath).toLowerCase();
    const etag = '"' + crypto.createHash('sha1').update(raw).digest('hex').slice(0, 16) + '"';
    const entry = {
        raw,
        gzip: zlib.gzipSync(raw, { level: 6 }),
        br: typeof zlib.brotliCompressSync === 'function'
            ? zlib.brotliCompressSync(raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } })
            : null,
        mime: MIME_TYPES[ext] || 'application/octet-stream',
        etag
    };
    staticCache.set(reqFile, entry);
    return entry;
}
// 서버 기동 시 index.html 미리 압축 캐싱
loadStaticAsset('/index.html');

const httpServer = http.createServer((req, res) => {
    const cleanUrl = (req.url || '/').split('?')[0];
    if (cleanUrl === '/health') {
        let totalPlayers = 0;
        rooms.forEach(r => { totalPlayers += r.players.size + (r.spectator ? 1 : 0); });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, rooms: rooms.size, players: totalPlayers }));
        return;
    }
    if (cleanUrl === '/api/qr') {
        const parsed = new URL(req.url || '/api/qr', 'http://localhost');
        const text = String(parsed.searchParams.get('text') || '').trim().slice(0, 320);
        if (!text) {
            res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('Missing text');
            return;
        }
        QRCode.toString(text, {
            type: 'svg',
            margin: 2,
            width: 280,
            errorCorrectionLevel: 'M',
            color: { dark: '#172822', light: '#ffffff' }
        }).then(svg => {
            res.writeHead(200, {
                'Content-Type': 'image/svg+xml; charset=utf-8',
                'Cache-Control': 'public, max-age=3600'
            });
            res.end(svg);
        }).catch(() => {
            res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('QR generation failed');
        });
        return;
    }

    const ALLOWED_STATIC = new Set(['/index.html', '/favicon.ico']);
    const reqFile = cleanUrl === '/' ? '/index.html' : cleanUrl;
    if (!ALLOWED_STATIC.has(reqFile)) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
    }

    const asset = loadStaticAsset(reqFile);
    if (!asset) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not Found');
        return;
    }

    if (req.headers['if-none-match'] === asset.etag) {
        res.writeHead(304, { 'ETag': asset.etag, 'Cache-Control': 'public, max-age=300' });
        res.end();
        return;
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '');
    const headers = {
        'Content-Type': asset.mime,
        'ETag': asset.etag,
        'Vary': 'Accept-Encoding',
        'Cache-Control': 'public, max-age=300'
    };
    if (asset.br && acceptEnc.includes('br')) {
        headers['Content-Encoding'] = 'br';
        res.writeHead(200, headers);
        res.end(asset.br);
    } else if (acceptEnc.includes('gzip')) {
        headers['Content-Encoding'] = 'gzip';
        res.writeHead(200, headers);
        res.end(asset.gzip);
    } else {
        res.writeHead(200, headers);
        res.end(asset.raw);
    }
});

// WebSocket perMessageDeflate 압축 (저CPU·저RAM 설정 -> 실시간 게임 트래픽 약 60% 절감!)
const wss = new WebSocketServer({
    server: httpServer,
    perMessageDeflate: {
        zlibDeflateOptions: { level: 3, memLevel: 7 },
        clientNoContextTakeover: true,
        serverNoContextTakeover: true,
        threshold: 256
    }
});
const LOBBY_GRACE_MS = 90000;
const SPEC_GRACE_MS = 90000;
const RACE_GRACE_MS = 300000;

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

// WebSocket + JSON 하트비트: Render/클라우드 프록시 유휴 끊김 방지 & 반열림 소켓 신속 감지
const wsHeartbeat = setInterval(() => {
    const now = Date.now();
    wss.clients.forEach(ws => {
        if (now - (ws.lastSeenAt || now) > 45000) {
            try { ws.terminate(); } catch (e) {}
            return;
        }
        try { ws.ping(); } catch (e) {}
    });
}, 15000);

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
                }, SPEC_GRACE_MS);
            }
            return;
        }

        const p = room.players.get(cid);
        if (!p) return;
        // 이미 새 소켓으로 재접속 완료된 경우 구 소켓 close 이벤트 무시
        if (p.ws && p.ws !== ws) return;
        p.ws = null;

        // 재접속 대기 중 조작 키가 눌린 채로 고정되지 않도록 즉시 해제 & 빈 좌석 공용 대행 즉시 반영
        if (p.teamId) {
            const team = room.teams.get(p.teamId);
            if (team) {
                if (team.memberInputs[p.id]) {
                    team.memberInputs[p.id] = { accel: false, left: false, right: false, reverse: false, jump: false, brake: false };
                }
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
            const graceMs = room.phase === 'lobby' ? LOBBY_GRACE_MS : RACE_GRACE_MS;
            broadcastLobby(room);
            p.disconnectTimer = setTimeout(() => {
                finalizePlayerRemoval(room, cid);
            }, graceMs);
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

        // 애플리케이션 레벨 하트비트 (클라우드 프록시 유휴 타임아웃 방지)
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
            if (found.teamId) {
                const team = room.teams.get(found.teamId);
                if (team) recomputeTeamInputs(room, team);
            }
            broadcastLobby(room);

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

            // 같은 닉네임으로 끊겨 있는 자리가 있으면 새 유령을 만들지 않고 원래 팀·좌석 그대로 복귀!
            let offlineMatch = null;
            for (const p of room.players.values()) {
                if (p.nickname === nickname && (!p.ws || p.ws.readyState !== 1)) {
                    offlineMatch = p;
                    break;
                }
            }
            if (offlineMatch) {
                handleDisconnect(true);
                if (offlineMatch.disconnectTimer) {
                    clearTimeout(offlineMatch.disconnectTimer);
                    offlineMatch.disconnectTimer = null;
                }
                const reconnectToken = generateReconnectToken();
                offlineMatch.ws = ws;
                offlineMatch.reconnectToken = reconnectToken;
                clientId = offlineMatch.id;
                currentRoom = room;
                isSpectator = false;
                if (offlineMatch.teamId) {
                    const team = room.teams.get(offlineMatch.teamId);
                    if (team) recomputeTeamInputs(room, team);
                }

                safeSend(ws, {
                    type: 'joined',
                    clientId,
                    roomCode: code,
                    isSpectator: false,
                    reconnectToken,
                    recovered: true,
                    map: getRoomMap(room)
                });
                broadcastLobby(room);
                if (room.phase === 'playing' || room.phase === 'countdown') {
                    safeSend(ws, {
                        type: 'raceStart',
                        countdownMs: room.phase === 'countdown' ? Math.max(0, room.raceStartedAt - Date.now()) : 0,
                        map: getRoomMap(room)
                    });
                }
                return;
            }

            if (room.players.size >= MAX_PLAYERS) {
                safeSend(ws, { type: 'error', msg: `방 정원(최대 ${MAX_PLAYERS}명)이 가득 찼습니다` });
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
                    if (tid >= 1 && tid <= MAX_TEAMS) {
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
                broadcastRoom(currentRoom, { type: 'toast', tone: 'ok', msg: '팀 자동 편성 완료' });
            } else if (msg.type === 'createEmptyTeam' && currentRoom.phase === 'lobby') {
                let tid = 1;
                while (currentRoom.teams.has(tid)) tid++;
                if (tid <= MAX_TEAMS) {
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
            } else if (msg.type === 'kickPlayer' && currentRoom.phase === 'lobby') {
                const pid = Number(msg.playerId);
                const target = currentRoom.players.get(pid);
                if (!target) return;
                if (target.disconnectTimer) {
                    clearTimeout(target.disconnectTimer);
                    target.disconnectTimer = null;
                }
                const targetWs = target.ws;
                target.ws = null;
                removePlayerFromCurrentAssignment(currentRoom, target);
                currentRoom.players.delete(pid);
                cleanupEmptyTeams(currentRoom);
                if (targetWs && targetWs.readyState === 1) {
                    safeSend(targetWs, { type: 'kicked', msg: '관전자가 방에서 내보냈습니다.' });
                    try { targetWs.close(); } catch (e) {}
                }
                broadcastLobby(currentRoom);
                broadcastRoom(currentRoom, { type: 'toast', tone: 'danger', msg: `${target.nickname}님을 내보냈습니다` });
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
            if (!canPlayerControlTeam(currentRoom, team, player.seat, msg.ctrl)) return;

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

// Render / Cloudtype 리버스 프록시 권장 Keep-Alive 타임아웃 설정
httpServer.keepAliveTimeout = 65000;
httpServer.headersTimeout = 66000;

httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[STARLIGHT FALLS] WebSocket Game Server listening on http://0.0.0.0:${PORT}`);
});

function gracefulShutdown(signal) {
    console.log(`[STARLIGHT FALLS] Received ${signal}, closing server...`);
    clearInterval(wsHeartbeat);
    rooms.forEach(room => destroyRoom(room, '서버가 재시작되어 방이 종료되었습니다.'));
    wss.close(() => {
        httpServer.close(() => process.exit(0));
    });
    setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));
process.on('SIGINT', () => gracefulShutdown('SIGINT'));
