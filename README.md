# MOVIN × 6thSense Viewer

TRACIN-R1 take와 6thSense EGO take를 한 시간축에서 보고 손으로 frame을 맞추는 뷰어. 계획과 설계 근거는 [PLAN.md](PLAN.md).

## 실행

```bash
npm install
npm run dev        # http://localhost:5173 (Chrome, Edge)
npm run app        # 빌드한 뒤 Electron 창으로
npm test           # 단위 시험
```

HEVC를 하드웨어로 풀 수 있는 GPU가 필요하다.

## 쓰는 법

1. 「폴더 열기」로 TRACIN take 폴더(`slots.idx`가 있는 폴더)와 EGO take 폴더(`video_live_0000.mp4`가 있는 폴더), 또는 둘을 담은 상위 폴더를 고른다.
2. 둘이 열리면 오른쪽 「수동 정렬」에서 맞춘다.
   - **분리(U)**: 소스마다 따로 넘긴다. Tab으로 넘길 소스를 바꾸고, 두 화면에 같은 순간이 뜨면 **여기서 맞추기(Enter)**.
   - **미세 조정**: `[` `]`로 EGO를 1 frame씩 당기거나 늦춘다. TRACIN은 그대로 둔다. EGO에서 사건이 먼저 보이면 늦추기, 나중에 보이면 당기기.
   - **anchor(M)**: 정지 상태에서 두 화면에 같은 사건의 "처음 보이는 frame"을 띄우고 찍는다. 반 frame 보정이 들어간다.
   - **확정**하면 두 take가 함께 있는 구간만 남아 길이가 맞춰진다. 원본 파일은 자르지 않는다.
   - 「정렬 기록 저장」은 `*.align.json`을, 「대응표 내보내기」는 slot ↔ EGO frame CSV를 내려받는다. take 폴더에는 쓰지 않는다.
3. Space 재생, ←/→ 1 frame, Shift 10 frame, Ctrl 1초, Home/End 겹침의 처음과 끝.

부호 규칙은 하나다: `t_TRACIN = scale × t_EGO + offsetSec`. 양수면 EGO가 늦게 시작한 것이다.

## 구조

- `src/core/tracin` take reader (색인, zstd record, motion FK, 점군, overlay, 영상 투영)
- `src/core/ego` EGO take reader (segment, `frame_map.csv` 시각, 눈 자르기)
- `src/core/media` MP4 sample 색인, WebCodecs frame 단위 디코더
- `src/core/align` 정렬 계산과 정렬 기록
- `src/app` 화면 (React, three.js)
- `sample-data/` 시험용 take (git에 넣지 않는다)
