# 🎅 STARLIGHT FALLS — 30인 산타 선물 배달 대작전 (클라우드 WebSocket 버전)

**1명의 관전자(진행자)**가 방을 만들고 **최대 60명(12팀)**이 닉네임으로 입장해 **4인 1팀 산타 썰매 레이스**를 펼치는 폴가이즈 스타일 3D 멀티플레이 웹 게임입니다.

외부 클라우드(Render / Cloudtype)에서 표준 **HTTPS / WSS(443 포트)**로 실행되므로, **학교 내부망 포트를 열거나 외부 터널링(Cloudflare Tunnel 등)을 쓰지 않아 학교 보안 규정을 준수**하면서 학교 Wi-Fi와 모바일 데이터 모두에서 안정적으로 접속됩니다.

---

## 🎮 게임 규칙 & 역할
- **👀 관전자 (방장 1명)**: 방 생성 · QR/초대 링크 공유 · 맵 선택 · 참가자 팀/방해꾼 수동 변경 · 4인 자동 재배정 · 레이스 시작/종료 · 조감도 및 팀별 중계 카메라 전환.
- **🎅 산타 배달 팀 (4인 1팀 자동 편성)**:
  - **P1**: `▲ 가속` (`W` / `↑`)
  - **P2**: `◀ 좌 조향` (`A` / `←`) + `점프` (`Space`)
  - **P3**: `▶ 우 조향` (`D` / `→`) + `점프` (`Space`, P2·P3 동시 입력 시 슈퍼 점프!)
  - **P4**: `▼ 후진` (`S` / `↓`) + `브레이크` (`Shift`) + 선물 투척
- **😈 방해꾼 (4인 미달 잔여 인원 자동 배정)**:
  - 코스 화면을 터치/클릭해 **❄️ 눈덩이/얼음 · ⭐ 별똥별 낙하 · 🦌 폭주 사슴**으로 팀들을 방해합니다.

---

## 🚀 무료(0원) 클라우드 배포 방법 (학교 내부망 터널링 없음!)

### 방법 1. Render 배포 (추천 · `render.yaml` 포함 · 싱가포르 리전)
1. 이 폴더 전체(`index.html`, `server.js`, `package.json`, `package-lock.json`, `render.yaml`)를 본인 GitHub 저장소에 업로드합니다.
2. [Render.com](https://render.com)에 GitHub 계정으로 로그인합니다.
3. 우측 상단 **New + → Blueprint** *(또는 **Web Service**)* 클릭 → 방금 올린 GitHub 저장소를 선택합니다.
   - **Blueprint**를 선택하면 `render.yaml` 설정(`Singapore` 리전, `npm install`, `npm start`, `/health`, 무료 플랜)이 자동 적용됩니다!
   - 수동(**Web Service**)으로 설정할 경우:
     - **Runtime**: `Node`
     - **Region**: `Singapore` (한국에서 지연 가장 적음)
     - **Build Command**: `npm install`
     - **Start Command**: `npm start`
     - **Health Check Path**: `/health`
     - **Instance Type**: `Free ($0/month)`
4. 배포 완료 후 발급된 `https://xxxx.onrender.com` 주소를 진행자·참가자에게 공유합니다!
   - **행사 팁**: Render 무료 플랜은 15분 동안 접속이 없으면 절전되므로 **수업·행사 시작 5분 전에 URL을 한 번 열어 깨워두세요.** (한 번 열려 진행 중에는 절전되지 않습니다.)

### 방법 2. Cloudtype(클라우드타입) 배포 (한국 리전 · 무료 티어)
1. [Cloudtype.io](https://cloudtype.io)에 GitHub 계정으로 로그인 → 새 프로젝트 → `+` 서비스 추가 → **Node.js** 선택.
2. GitHub 저장소 연결 → 포트 `3000`, 설치 명령어 `npm install`, 시작 명령어 `npm start` 지정 후 배포합니다.
3. 발급된 `https://...` 도메인으로 바로 접속합니다.

---

## 💻 개발/사전 테스트용 로컬 실행 (내 PC 혼자 확인용)
```bash
npm install
npm start
```
브라우저에서 `http://localhost:3000`으로 접속해 테스트할 수 있습니다.
