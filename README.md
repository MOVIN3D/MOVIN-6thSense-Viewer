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

## 빌드 (Windows, macOS)

```bash
npm run dist        # Windows: release/MOVIN-6thSense-Viewer-<version>.exe (portable)
npm run dist:mac    # macOS에서만: release/…-mac-arm64.dmg, …-mac-x64.dmg 와 zip
```

GitHub Actions(`.github/workflows/build.yml`)가 같은 일을 두 플랫폼에서 한다. push와 pull request마다 타입 검사와 시험을 돌리고, `v0.1.9` 같은 태그를 push하면 Windows와 macOS 앱을 빌드해 그 태그의 **draft release**에 붙인다(확인 뒤 직접 공개). Actions 화면에서 수동으로 실행하면 앱이 그 실행의 artifact로 남는다. 손 패널은 배포 앱에서 뺀다(`VITE_HANDS=0`).

- 서명 인증서가 없다. Windows 앱은 서명되지 않고, macOS 앱은 ad-hoc 서명이다. macOS에서 받은 앱은 처음 한 번 `xattr -cr "/Applications/MOVIN 6thSense Viewer.app"`로 격리 표시를 지워야 열린다.
- 그래픽 칩이 둘인 노트북에서는 빠른 쪽을 쓰도록 요청한다(`electron/main.cjs`의 `force_high_performance_gpu`).
- Mac 없이 macOS zip을 만들어야 할 때는 `tools/build_mac_zip.py`를 쓴다(서명 없음).

## 쓰는 법

1. 「폴더 열기」로 TRACIN take 폴더(`slots.idx`가 있는 폴더)와 EGO take 폴더(`video_live_0000.mp4`가 있는 폴더), 또는 둘을 담은 상위 폴더를 고른다.
2. 둘이 열리면 오른쪽 「수동 정렬」에서 맞춘다.
   - **분리(U)**: 소스마다 따로 넘긴다. Tab으로 넘길 소스를 바꾸고, 두 화면에 같은 순간이 뜨면 **여기서 맞추기(Enter)**.
   - **미세 조정**: `[` `]`로 EGO를 1 frame씩 당기거나 늦춘다. TRACIN은 그대로 둔다. EGO에서 사건이 먼저 보이면 늦추기, 나중에 보이면 당기기.
   - **anchor(M)**: 정지 상태에서 두 화면에 같은 사건의 "처음 보이는 frame"을 띄우고 찍는다. 반 frame 보정이 들어간다.
   - **확정**하면 두 take가 함께 있는 구간만 남아 길이가 맞춰진다. 원본 파일은 자르지 않는다.
   - 「정렬 기록 저장」은 `*.align.json`을, 「대응표 내보내기」는 slot ↔ EGO frame CSV를 내려받는다. take 폴더에는 쓰지 않는다.
3. Space 재생, ←/→ 1 frame, Shift 10 frame, Ctrl 1초, Home/End 겹침의 처음과 끝.

오른쪽 「Motion」 패널은 TRACIN 폴더에 온라인 모션(`motion.bin.zst`)과 오프라인 모션(`motion_offline.bin.zst`, 촬영 뒤 다시 계산한 모션)이 있는지 보여 준다. 오프라인 모션이 있으면 「Show offline next to online」으로 TRACIN 패널 안에 Online · Offline 두 3D 화면을 나란히 본다(시점은 함께 움직인다). 각 3D 화면의 오른쪽 위에는 그 모션을 겹쳐 그린 TRACIN 영상이 작게 있고, 누르면 커진다. 파일 규칙은 [docs/ALIGNED_EXPORT_SPEC.md](docs/ALIGNED_EXPORT_SPEC.md) 7.5절.

부호 규칙은 하나다: `t_TRACIN = scale × t_EGO + offsetSec`. 양수면 EGO가 늦게 시작한 것이다.

## 손 (EGO 핸드트래킹으로 TRACIN 손가락 다듬기)

오른쪽 「Hands」 패널에서 한다. EGO take에 스테레오 보정값(`calibration.json`)이 있어야 한다.

1. **Track hands**: EGO 프레임마다 착용자의 양손을 찾는다. 모델은 앱에 들어 있는 MediaPipe Hand Landmarker(Apache-2.0)이고 네트워크를 쓰지 않는다. 두 눈에서 각각 찾아 삼각측량으로 합친다. 샘플(85초, 2561프레임)이 RTX 5090 Laptop에서 약 4.5분 걸렸다.
2. **show**: 찾은 손을 EGO 화면에 그린다. 선은 두 눈을 합친 3D 손을 그 눈에 투영한 것, 흰 점은 그 눈에서 모델이 찍은 위치다. 흐린 손은 한쪽 눈에서만 보인 손이다.
3. **polished fingers**: TRACIN 손가락 15관절 × 양손을 EGO 손과 합쳐 3D 뷰에 보인다. 합치는 방법은 옆의 선택 상자로 고른다(아래 「합치는 방법」). 손가락은 손바닥 기준 회전이라 EGO 카메라가 머리 어디에 달렸는지 몰라도 된다(시간 정렬만 맞으면 된다). 손목과 팔은 건드리지 않는다.
4. **TRACIN fingers on EGO**: TRACIN 모션의 손가락 자세(파란 선)를 EGO 화면의 손 위에 겹쳐 그린다. polished를 켜고 끄며 실제 손가락과 비교한다.
5. **Export polished…**: 다듬은 TRACIN take를 `<이름>_polished`(aligned 쌍이면 `<이름>_polished_aligned`) 폴더로 쓴다. 형식은 그대로이고 손가락 회전만 다르다. 원본은 바뀌지 않는다. `take.json`에 `movin_hand_polish`(모델, 방법, 통계, 각도별 TRACIN 반영 비중)가 들어가고, `hand_polish.csv`에 slot별로 손가락이 EGO에 기대는 정도(0–1)가 적힌다.

정렬(offset)을 바꾸면 polished도 그 정렬로 다시 계산된다. 구현은 `src/core/hands`(fisheye 모델과 가상 pinhole crop, 스테레오 결합, 리타게팅, 시간 융합)에 있고, 손 모델은 `HandModel` 인터페이스 뒤에 있어 다른 모델로 바꿀 수 있다.

### 합치는 방법

**blend (기본).** 손가락 각도 하나하나를 두 장비가 함께 재는 매끄러운 신호로 본다.

- 뼈의 회전을 "어디를 가리키는가"(굽힘, 벌림)와 "제 축으로 얼마나 돌았는가"(roll)로 나눈다. 랜드마크로는 roll을 알 수 없으므로 roll은 항상 TRACIN 값이다. 샘플 take의 엄지 뼈에는 약 30°의 roll이 들어 있다.
- EGO 측정값은 프레임마다 믿는 정도가 다르다. 한쪽 눈에서만 보였거나, 모델 점수가 낮거나, 손가락이 관절 한계를 벗어나게 나왔거나, 그 각도가 손가락을 카메라 쪽으로(시선 방향으로) 움직이는 각도면 덜 믿는다.
- TRACIN이 각도마다 얼마나 쓸모 있는지는 그 take에서 잰다. EGO가 잘 보는 프레임에서 둘을 비교해 각도별 반영 비중과 평균 차이를 구한다. 샘플에서는 네 손가락 첫 관절의 굽힘만 비중이 0.2–0.75였고(상관 0.3–0.6), 나머지 각도는 0에 가까웠다. 패널의 「TRACIN」 줄이 이 값이다.
- 칼만 스무더(`smoother.ts`)가 둘을 시간축에서 합친다. EGO의 프레임 간 떨림(샘플에서 각도당 3–5°)을 걸러 내고, EGO가 잠깐 놓친 구간을 매끄럽게 잇는다.
- EGO가 손을 놓치면 0.5초 동안은 보정한 TRACIN을 따르고, 그 뒤 2초에 걸쳐 TRACIN 원래 값으로 돌아간다. EGO가 한참 못 본 구간은 원본과 비트 단위로 같다.

**swap.** 처음 만든 방법이고 비교용으로 남겼다. EGO가 손을 본 구간의 손가락 회전을 통째로 바꾸고 구간 끝 8 slot에서 섞는다. roll이 사라지고(엄지 평균 31°), EGO가 0.13초 넘게 비면 그 구간은 TRACIN 원본이 된다.

샘플 take에서 EGO 프레임을 일부러 가리고 그 자리를 맞히게 한 결과(가린 EGO 측정값과의 RMS 차이, 측정값 자체의 잡음이 약 5°):

| 가린 길이 | TRACIN 원본 | swap | blend |
|---|---|---|---|
| 1프레임 | 21.0° | 7.6° | 5.8° |
| 0.13초 | 21.0° | 21.0° | 6.8° |
| 0.5초 | 21.8° | 21.8° | 10.7° |
| 1초 | 21.4° | 21.4° | 12.8° |
| 4초 | 20.3° | 20.3° | 15.1° |

slot 간 각가속도의 RMS는 TRACIN 원본 1.02°, swap 1.24°, blend 0.30°였다. 이 비교의 기준은 EGO(MediaPipe) 자신이므로 "EGO와 얼마나 일관되는가"를 잰 것이고, 실제 손과의 오차는 아니다.

## 구조

- `src/core/tracin` take reader (색인, zstd record, motion FK, 점군, overlay, 영상 투영)
- `src/core/ego` EGO take reader (segment, `frame_map.csv` 시각, 눈 자르기)
- `src/core/media` MP4 sample 색인, WebCodecs frame 단위 디코더
- `src/core/align` 정렬 계산과 정렬 기록
- `src/core/hands` EGO 손 추적과 TRACIN 손가락 다듬기
- `src/app` 화면 (React, three.js)
- `sample-data/` 시험용 take (git에 넣지 않는다)
