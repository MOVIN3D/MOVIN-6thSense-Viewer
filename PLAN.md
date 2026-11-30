# MOVIN TRACIN-R1 × 6thSense EGO 통합 뷰어 개발 계획

| 항목 | 값 |
|---|---|
| 문서 | `PLAN.md`, 초안 v0.3, 2026-11-30 (v0.2: 3.6 수동 프레임 정렬 추가. v0.3: 3.6을 다시 쓰고 5.3, 5.4, 7, 8.4, 9, 10, 12절을 맞춤) |
| 목적 | TRACIN-R1 take와 6thSense EGO 카메라 take를 한 시간축에서 함께 보는 뷰어의 범위, 설계, 순서를 정한다 |
| 근거 자료 | ① TRACIN-R take 데이터 형식 명세 ② EGO Camera API: Integrator Guide v1.8.28 ③ 카메라 DPLY OT (1절) |
| 표시 | 자료에 없어 이 문서가 정한 것은 **[제안]**, 자료에서 미루어 본 것은 **[추정]**, 실제 샘플로 확인해야 하는 것은 **[미확인]** |
| 상태 | 12절의 결정과 확인 사항이 정해지면 고친다 |

---

## 0. 요약

**만드는 것.** TRACIN-R1 take(3인칭 영상, 55관절 motion, LiDAR 점군, overlay)와 6thSense EYE2 Pro take(머리에 단 1인칭 스테레오 영상, IMU)를 하나의 시간축에 올려 함께 재생하고 검사하는 데스크톱 뷰어.

**자료를 검토해 알게 된 것.**

1. ①은 뷰어의 기능 명세가 아니라 **take 데이터 형식 명세**다. 화면, 기능, 일정에 대한 요구는 세 자료 어디에도 없다. 그래서 4절의 요구사항은 이 문서의 제안이고 확정이 필요하다.
2. 두 장비는 **시계도 좌표계도 공유하지 않는다.** TRACIN은 센서 PTP 시계(UTC ns)에 맞춘 60 Hz slot 격자를 쓰고, EGO 카메라는 배터리 시계가 없어 연결한 기기가 넣어 준 시각으로 30 fps를 찍는다. **시간 동기화가 통합의 중심 과제**다(3.2).
3. EGO 기본 take에는 `imu.csv`가 없다. IMU는 영상 왼쪽 끝 띠에 들어 있고 6thSense의 오프라인 도구로만 꺼낸다. 자동 동기화와 공간 정합은 이 도구를 받을 수 있느냐에 달려 있다.
4. EGO take 안 파일들의 스키마(`metadata.json`, `frame_map.csv`, `encode_gaps.json`)와 영상의 화소 배치는 자료에 없다. **실제 샘플 take로 실측**해야 설계가 굳는다(M0).
5. EGO take는 길고(수십 분에서 1시간 이상 **[추정]**) TRACIN take는 짧다(수 초에서 수 분). take 하나 대 하나가 아니라 **시간이 겹치는 구간**으로 묶어야 한다(3.1).

6. 팀의 촬영 방식은 `POST /api/time` 뒤에 두 녹화를 함께 시작하고 남는 차이를 손으로 맞추는 것이다. **수동 프레임 정렬이 당분간의 주된 동기 방법**이고(3.6), 함께 시작해도 초 단위로 어긋날 수 있어 **[추정]** 도구가 frame 단위와 초 단위를 모두 다뤄야 한다.

**권장 방향.** 웹 기술 코어(TypeScript, WebCodecs, three.js)를 Electron 데스크톱 앱으로 싼다. Python은 기준값을 만드는 검증 도구로만 쓴다(5.1).

**순서.** M0 준비와 실측 → M0.5 얇은 수동 정렬기 → M1 TRACIN reader → M2 TRACIN 뷰어 → M3 EGO reader와 뷰어 → M4 통합 세션과 수동 정렬 → M5 자동 동기 → (선택) M6 공간 정합, M7 카메라 연동 → M8 마감. M0–M4가 MVP다(7절).

**먼저 필요한 것.** 두 장비로 동시에 찍은 샘플 한 세트, 6thSense 오프라인 도구, 12.1의 결정 6가지.

---

## 1. 검토한 자료

| # | 자료 | 실제 내용 | 읽은 범위 |
|---|---|---|---|
| ① | 아티팩트 "App take format" (원본: MOVIN-App-Lite `docs/TAKE_FORMAT.md`, 2026-11-30) | TRACIN-R take 폴더의 데이터 형식(format_version 1): 파일, byte 배치, 좌표계, 시간, 빠진 데이터, Python 예, 실제 take 풀이 | 1–9절 전체 |
| ② | `EGO-Camera-API-Integrator-Guide-v1.8.28.pdf` (6thSense, 2026-10-12, 104쪽) | EGO 카메라의 HTTP API: 연결, 인증, 녹화, take 내려받기, 프리뷰, Wi-Fi, 저장, 업로드, API reference | 전체 |
| ③ | `카메라 DPLY OT.pdf` (6thSense, 슬라이드 10장) | EYE2 Pro 운용 교육 자료: 사양, 전원, 착용, 영상 확인, SD 카드 업로드 | 전체(그림 포함) |

① 주소: <https://claude.ai/artifact/VC5TWGUEwJcydznLmtKcog>. ②③은 작성 시점에 다운로드 폴더에 있었다.

---

## 2. 데이터 소스 요약

### 2.1 TRACIN-R take (①)

take 하나는 사람 한 명을 캡처한 구간 하나다. 폴더 이름은 `<name>_<yyyyMMdd-HHmmss>[-n]`.

| 데이터 | 파일 | 주기 | 내용 | 단위·좌표 |
|---|---|---|---|---|
| motion | `motion.bin.zst` | 60 Hz | 55 bone의 위치와 6D 회전, 발 접촉 2개, skeleton offset | m, world |
| 영상 | `video.mp4` | 60 Hz | HEVC 1920 × 1200, 약 20 Mbps, fragmented MP4, 왜곡 보정 안 한 원본 | pixel |
| 점군 | `points.bin.zst` | 20 Hz | (x, y, z, intensity) sweep당 약 27,000점, 추적 대상 사람의 점 표시 | mm 정수, world |
| overlay | `overlay.bin.zst` | 20 Hz | 사람별 윤곽과 상자, COCO 17 keypoint, 손 상자 | pixel |
| slot 표 | `slots.idx` | 60 Hz | slot의 시각, 있는 데이터(presence), 영상 frame 번호 | ns |
| record 색인 | `chunks.idx` | zstd frame마다 | 세 record 파일의 chunk 위치 | byte |
| meta | `take.json` | take마다 | calibration, 바닥 변환(`floor_T`), 빠짐 목록 | JSON |

뷰어 설계를 좌우하는 규칙:

- **시간축은 60 Hz slot 격자 하나다.** `slot_seq = sweep_id × 3 + sub`가 모든 stream을 잇는 key다. take 안 번호는 `i = slot_seq − first_slot_seq`, take 안 시각은 `i / 60 s`. 격자에는 빈칸이 없다(①3.3).
- **절대 시각**은 `slots.idx`의 `frameTimeNs`(센서 장치의 PTP 동기 시계, UTC ns)다. `take.json`의 `started_at`, `start_wall_ms`는 녹화 기기의 시계라 섞어 쓰지 않는다.
- 20 Hz 데이터(점군, overlay)는 sweep의 sub 0 slot에 속한다. sub 1, 2 slot에서는 같은 sweep의 것을 쓴다.
- **slot ↔ 영상 frame은 `videoFrame`만 쓴다.** 빠진 frame이 있으면 sample 번호와 slot 번호가 어긋난다(①5.6).
- world 좌표계는 오른손, x 오른쪽, y 위, z 뒤, 단위 m, 바닥이 y = 0이다. 원점은 옛 take(센서 바로 아래)와 새 take(센서 앞 3.5 m)가 다르고 `floor_T`의 `T[11]`로 구별한다(①3.1, 8).
- world → 영상 pixel은 `T_cam_lidar · inverse(floor_T)` 뒤에 OpenCV rational 왜곡을 적용한다(①3.2). 영상과 overlay는 왜곡 보정하지 않은 pixel 공간이다.
- 영상 색은 태그와 상관없이 full range BT.601로 변환한다. 옛 take는 태그가 틀렸다(①5.6).
- 녹화는 받은 그대로다. 보간이나 값 유지가 없으므로 빈칸을 어떻게 보일지는 뷰어가 정한다(①7.3).

구현할 때 걸리는 세부는 부록 B에 모았다.

### 2.2 6thSense EGO take (②③)

**장비(③).** EYE2 Pro: 듀얼 글로벌 셔터 스테레오, 카메라당 1920 × 1200, 30 fps, 화각 대각 132° / 수평 121° / 수직 92°, baseline 80 mm(제품별 calibration), IMU(가속도, 자이로) 약 300 Hz, 프레임 동기와 영상 내 데이터 임베딩, 탈착식 microSD, Wi-Fi(자체 핫스팟 또는 현장망)와 USB-C, 원버튼 녹화. 머리 밴드로 이마에 달아 손을 내려다보게 쓴다(손이 화면에 들어와야 한다). 보조배터리 10,000 mAh로 약 7시간.

**take 폴더(②).** SD 카드 `recordings/` 아래 `ego_<YYYYMMDD>_<HHMMSS>_<device_id>[_n]`. 시각은 카메라의 지역 시각, `device_id`는 6자(예: `16A020`).

| 파일 | 내용 | 뷰어에서 |
|---|---|---|
| `video_live_NNNN.mp4` | H.265, 30초 segment(약 45 MB), segment마다 따로 재생된다 | 영상 |
| `video.mp4` | 카메라에서 segment를 이어 붙였을 때(synthesize). segment는 지워졌을 수 있다 | 영상 |
| `metadata.json` | 길이, frame 수, clock source, stop reason, `take_context`, 1.8.26부터 `activity`, 1.8.28부터 fleet evidence | 정보, 시각 기준 |
| `calibration.json` | 촬영 당시의 스테레오 calibration | 눈 분리, 투영 |
| `frame_map.csv` | segment에 들어간 frame마다 capture sequence 번호와 수신 시각 | frame ↔ 시각 |
| `encode_gaps.json` | segment에 못 들어간 frame과 그 이유 | 빠진 frame 표시 |
| `imu.csv`, `frames.csv` | **기본 take에는 없다.** 6thSense 오프라인 도구가 만든다(raw container take는 카메라가 추출) | IMU 그래프, 정밀 시각, 자동 동기 |
| `take_context.json`, `diagnostics.json`, `diag_series.json`, `card_verify.json`, `take_start.json` 등 | 세션 정보와 진단 | 있으면 정보 패널에 |
| `capture.egoc` | live encode를 못 하는 기기와 시뮬레이터가 쓰는 raw container | 재생 대상 아님(11절) |

- **영상 화소 배치.** 프레임은 두 눈을 나란히 붙인 스테레오 전체이고 왼쪽 끝에 IMU 띠가 있다. 크기는 약 4000 × 1200(`cam_info: "GST MJPEG 4000x1200@30"`). calibration의 눈 하나는 1920 × 1200이고 **cam0가 오른쪽 눈으로 나란한 프레임의 앞 절반, cam1이 왼쪽 눈**이다(② `GET /api/calibration`). 띠 폭은 160 px로 보인다 **[추정: 4000 − 2 × 1920]**. 녹화 파일도 같은 배치인지는 **[미확인]**.
- **회전.** 카메라를 뒤집어 달았는지(`preview_rotate_180`)는 take에 기록되지 않는다. 녹화는 센서가 준 그대로다. 뷰어가 기기별 회전 설정을 가져야 한다.
- **IMU.** `imu.csv`의 열은 `timestamp_us, ax_ms2, ay_ms2, az_ms2, gx_degs, gy_degs, gz_degs`. `frames.csv`의 열은 `frame_index, exp_start_us, exp_end_us, exp_duration_us, n_imu_samples, sequence, host_recv_ts_us, barcode_ok`.
- **calibration.** schema `opencv-stereo`, `distortion_model: kannala_brandt`. 눈별 `K`와 `dist`(4계수), `stereo.R`, `stereo.T`(m), `baseline_m`. 1.8.26부터 `camera_to_imu`(`p_camera_left = R · p_imu + t_m`)가 있고, 기구 추정값이면 `per_unit_measured: false`다. 내려받을 때 채워 넣은 calibration(`backfill`)은 촬영 당시 것이라는 증거가 아니다.
- **시계.** 카메라에는 배터리 시계가 없다. take 이름과 take 안의 모든 시각은 연결한 기기가 `POST /api/time`으로 넣어 준 시각(`clock_source: client`)이나 NTP(`ntp`)에서 온다. 아무도 맞춰 주지 않으면 `restored`나 `unsynced`이고 그 시각은 믿을 수 없다.
- **길이.** segment는 30초에 약 45 MB다. ③의 업로드 화면 예(에피소드 하나에 파일 37–191개, 1.3–7.7 GB)로 보면 take 하나가 15–90분쯤이다 **[추정]**.
- **입수 경로.** (a) SD 카드의 `recordings/`를 PC로 복사한다. ③의 절차는 업로드 뒤 카드를 포맷하므로 그 전에 복사해야 한다. (b) 카메라 HTTP API로 내려받는다(부록 A). (c) 6thSense 클라우드에 올라간 것을 받는다. 방법은 **[미확인]**.

### 2.3 나란히 보기

| | TRACIN-R | EGO (EYE2 Pro) |
|---|---|---|
| 시점 | 3인칭, 센서 고정 | 1인칭, 머리 장착 |
| 영상 | HEVC 1920 × 1200, 60 Hz, 파일 하나(fragmented MP4) | H.265 약 4000 × 1200, 30 fps, 30초 segment 여러 개 |
| 그 밖의 데이터 | motion 60 Hz, 점군과 overlay 20 Hz | IMU 약 300 Hz(영상 띠에 임베딩) |
| 시간 격자 | slot, 60 Hz, 빈칸 없음 | capture sequence, 30 fps 근처, 빠진 frame은 `encode_gaps.json` |
| 절대 시각 | 센서 PTP 시계, UTC ns | 연결한 기기나 NTP가 맞춘 카메라 시계 + 센서 µs 시계 |
| 좌표계 | 바닥 기준 world(m) | 카메라 기준. world와 이어 주는 정보가 없다 |
| 카메라 모델 | OpenCV rational(8계수) | Kannala–Brandt fisheye(4계수) |
| 빠진 데이터 표시 | presence bit, `gaps`, `missing` | `encode_gaps.json`, `interrupted`, `truncated` |
| take 길이 | 수 초에서 수 분 | 수십 분에서 1시간 이상 **[추정]** |

---

## 3. 통합의 핵심 과제와 접근

### 3.1 세션: 무엇과 무엇을 묶나

- **세션**은 한 시간축에 올린 소스의 묶음이다. 소스는 TRACIN take 하나 또는 EGO take 하나(기기별)이고, 소스끼리 일부만 겹쳐도 된다.
- 대표 경우는 둘이다. (a) TRACIN take 하나를 열고 겹치는 EGO 구간을 붙인다. (b) 긴 EGO take 하나를 열고 그 안에 들어가는 TRACIN take 여러 개를 타임라인의 블록으로 본다.
- 짝을 찾는 순서: 사람이 지정 → 시계로 겹침 계산(EGO `clock_source`가 `ntp`나 `client`일 때만 믿는다) → 신호 상관으로 찾기(M5, 시계가 틀려도 머리 움직임으로 위치를 찾는다).
- EGO 기기는 여러 대일 수 있다(②의 예에는 이름이 "left wrist"인 카메라가 나온다). 소스는 `device_id`로 구별하고 개수를 고정하지 않는다.
- TRACIN만 열어도, EGO만 열어도 뷰어는 온전히 동작한다.

### 3.2 시간 동기화

관련된 시계는 넷이다.

| 시계 | 쓰이는 값 | 성질 |
|---|---|---|
| TRACIN 센서 시계 | `frameTimeNs`, `sweep_start_ns`, `source_frame_time_ns`, `video.first_capture_time_ns` | PTP 동기, UTC ns. 실제 UTC와 얼마나 맞는지는 **[미확인]** |
| TRACIN 녹화 기기 시계 | `started_at`, `start_wall_ms`, `slots.idx`의 `rxMs` | PC나 iPhone의 시계. 센서 시계와 맞춰져 있지 않다 |
| EGO 카메라 시계 | 폴더 이름, `metadata.json`의 시각, `frame_map.csv`의 수신 시각, `host_recv_ts_us` | 연결한 기기나 NTP가 맞춘다. 오차는 수십 ms에서 수 초, 안 맞췄으면 쓸 수 없다 |
| EGO 센서 시계 | `exp_start_us`, IMU `timestamp_us` | µs. 실제 시각과는 clock anchor(`phone_time`)로 이어진다. 변환 방법은 **[미확인]** |

기준 시간축은 세션의 기준 소스가 준다. TRACIN take 하나를 중심으로 볼 때는 그 센서 시계이고, 긴 EGO take에 TRACIN take 여러 개를 얹을 때는 EGO 시계다. 다른 소스는 쌍마다 `t_기준 = a · t_소스 + b`로 옮긴다(`a`는 drift, 짧은 구간에서는 1). 오프셋을 구하는 방법은 세 층으로 쌓는다.

**1층: 시계로 거칠게(초 단위).**

- EGO 쪽은 `metadata.json`의 시각과 clock source를 읽는다. `ntp`나 `client`가 아니면 이 층을 건너뛴다.
- TRACIN의 두 시계를 잇는 방법 **[제안]**: slot마다 `(start_wall_ms + rxMs) − frameTimeNs / 10⁶`을 구하면 (녹화 기기 시계 − 센서 시계) + 전송 지연이다. 그 최솟값이 두 시계의 차이에 가깝다. EGO 시계를 녹화 기기와 같은 기기가 맞췄다면 이 값이 첫 오프셋이 된다. `rxMs`는 참고용 field라서 결과는 후보로만 쓴다.

**2층: 신호로 정밀하게(ms 단위).** 머리가 움직이면 두 장비가 같은 회전을 본다.

- TRACIN: Head bone(8)의 world 회전에서 각속도의 크기를 구한다(60 Hz). 자세가 없는 slot, `PersonLost`, `PersonSuspect` slot은 가린다. motion record의 각속도 field는 쓰지 않는다(①7.4).
- EGO: `imu.csv` 자이로의 크기(deg/s → rad/s). 크기만 쓰므로 카메라가 머리에 어떤 각도로 달렸는지 몰라도 된다.
- 두 신호를 같은 주기로 다시 뽑아 정규화 상관을 구하고, 봉우리를 포물선으로 보간해 frame보다 잘게 오프셋을 얻는다. 봉우리 높이와, 둘째 봉우리와의 비를 품질 점수로 남긴다.
- 긴 구간은 창을 나눠 오프셋을 여러 번 구하고 직선을 맞춰 drift를 얻는다. 20 ppm이면 1시간에 72 ms다.
- IMU를 못 구할 때의 대체: EGO 영상의 optical flow 크기를 회전 속도 대신 쓴다(Python 전처리, 정확도는 낮다).

**3층: 사람이 맞춤(항상 가능, 최종 권한).** 당분간의 주된 방법이다. 조작, anchor, 저장은 3.6에 따로 정했다. 자동 결과를 덮어쓸 수 있다.

**EGO frame의 시각.** `frames.csv`가 있으면 노출 중간 시각을 쓴다. 없으면 `frame_map.csv`의 수신 시각을 구간별 직선으로 맞춰 jitter를 뺀 값을 쓴다. 그것도 못 읽으면 영상 sample 시각으로 내린다(3.6.2). 30 fps 고정으로 가정하지 않는다.

**목표 정확도 [제안].** 수동은 보정한 정밀 anchor 하나로 25 ms 이하, 셋 이상이면 10 ms 안팎. 자동 10 ms 이하.

### 3.3 공간 정합 (선택, M6)

EGO 카메라의 world 자세를 알면 3D 뷰에 1인칭 카메라의 위치와 화각을 그릴 수 있고, TRACIN의 손과 팔 관절을 1인칭 영상 위에 겹칠 수 있다. 동기와 calibration이 맞는지 한눈에 확인하는 수단이기도 하다.

- 변환 사슬: world ← Head(FK, 시각마다) ← IMU(장착 변환, 미지수) ← 왼쪽 카메라(`camera_to_imu`의 역변환). 오른쪽 카메라는 `stereo.R`, `stereo.T`로 잇는다.
- 장착 회전: 동기를 맞춘 뒤 머리 각속도 벡터와 자이로 벡터를 가장 잘 겹치는 회전을 구한다(Kabsch). 끄덕임과 도리질처럼 두 축 이상의 움직임이 있어야 풀린다.
- 장착 위치: 자이로만으로는 안 나온다. 이마 위치의 공칭값에서 시작해 화면을 보며 6자유도를 손으로 조정한다. 여유가 있으면 1인칭 영상의 손 검출과 투영한 손 관절의 차이를 줄이도록 다듬는다.
- 투영: Kannala–Brandt(OpenCV fisheye) 모델로 왜곡된 원본 pixel에 바로 그린다. 프레임 안 위치는 띠 폭과 눈 절반의 offset을 더한다.
- 한계: TRACIN은 marker 없는 추정이다. 머리 방향이 1° 틀리면 1인칭 영상에서 약 16 px 어긋난다(수평 121°가 1920 px에 펼쳐진다). 겹친 그림은 대략 맞는지 보는 용도이고 정밀 라벨이 아니다. 밴드를 고쳐 쓰면 장착 변환이 바뀌므로 take마다 구한다.

### 3.4 영상 디코딩과 성능

- 동시에 푸는 것은 TRACIN HEVC 1920 × 1200 @ 60과 EGO H.265 약 4000 × 1200 @ 30이다. 하드웨어 디코드가 사실상 필수다.
- **frame 단위로 정확해야 한다.** TRACIN은 `videoFrame`(sample 번호)으로, EGO는 `frame_map.csv`의 순서로 frame을 집는다. `<video>` 태그의 seek는 sample 번호를 보장하지 않으므로 MP4 sample 색인을 직접 만들고 WebCodecs로 푼다.
- TRACIN 영상은 fragmented MP4이고 `moov`의 sample table이 비어 있다. `moof`를 훑어 색인을 만든다. timescale은 `mdhd`에서 읽고(57,600 또는 1,000,000), 한 `traf`에 `trun`이 여럿이면 이어서 센다(①5.6).
- TRACIN은 B-frame이 없고 keyframe이 30 sample마다 있어서 임의 위치로 갈 때 최대 29 frame을 더 풀면 된다. EGO의 GOP 구조는 **[미확인]**.
- 색: 디코더 설정에서 색 공간을 full range BT.601로 고정한다. 그 설정이 듣지 않으면 YUV 평면을 받아 shader에서 직접 변환한다(①5.6의 식). 기준은 ffmpeg `setparams` 경로로 뽑은 PNG와의 평균 차이 1/255 이하.
- 큰 데이터는 통째로 올리지 않는다. 점군은 푼 크기가 초당 약 3.8 MB(27,000점 × 7 B × 20 Hz)라 `chunks.idx`로 필요한 chunk만 풀고 LRU로 버린다. motion은 slot당 4 KB라 미리 다 읽어도 된다(5분에 약 72 MB). EGO는 재생 위치 근처의 segment만 연다.
- 디코드, zstd, FK는 worker에서 하고 재생 위치 앞 1–2초를 미리 읽는다.

### 3.5 빠진 데이터와 호환성

- 빠진 것은 숨기지 않는다. 영상 frame이 없는 slot에서는 앞 frame을 흐리게 유지하고 "frame 없음"을 띄운다. 자세가 없는 slot에서는 skeleton을 그리지 않는다(선택 기능: ①6.4 규칙대로 6 slot 이하만 보간해 보이기).
- 타임라인 레인으로 한눈에 보인다: presence(영상, motion, overlay, 점군, MotionEmpty), `gaps`, `flags`(PersonLost, PersonSuspect, 손 유효), EGO의 빠진 frame.
- TRACIN: 옛/새 원점, zstd header 유무, 색 태그, 점군 `PersonFirst` 유무를 날짜가 아니라 field 값으로 판단한다(①8). `take.json`이 없는 미완성 take는 `take.start.json`과 색인의 온전한 부분으로 읽는다(①7.2). `format_version`이 1보다 크면 경고하고 읽는다.
- EGO: 모르는 field는 무시한다. firmware가 스스로 올라가므로 버전 문자열이 아니라 field가 있는지로 판단한다(②). `interrupted`, `truncated` take도 쓰인 데까지 읽는다.

### 3.6 수동 프레임 정렬

팀의 촬영 방식(2026-11-30)은 캡처 앱이 `POST /api/time`을 보낸 뒤 두 녹화를 함께 시작하고, 남는 차이를 뷰어에서 손으로 맞추는 것이다. 그래서 수동 정렬은 보조 수단이 아니라 **당분간의 주된 동기 방법**이다. 이 절의 동작, 수치, 이름은 모두 **[제안]**이다.

#### 3.6.1 전제

- 다루는 상황은 둘이다. (a) 함께 시작한 쌍, (b) 따로 시작해 오프셋을 모르는 비동기 쌍(수 초에서 수 분).
- **(a)도 "몇 frame"이 아닐 수 있다.** `POST /api/record/start`의 응답에는 시작 시각이 없고, 요청에서 첫 녹화 frame까지의 시간은 ②에 없다 **[미확인]**. 프리뷰에 대해서는 잠든 capture pipeline의 첫 frame이 1–2초 걸린다고 적혀 있다. 시작만 맞춘 쌍은 초 단위로 어긋날 수 있다 **[추정]**. 도구는 frame 단위 미세 조정과 초 단위 탐색을 모두 해야 한다.
- 시계를 쓰면 더 가깝게 시작한다. `applied: true`인 `/api/time`은 카메라 시계를 녹화 기기 시계에 요청 왕복 시간 안으로 맞춘다. 그러면 EGO의 frame 시각과 TRACIN의 `start_wall_ms + rxMs`가 같은 시계에서 만나고, 남는 것은 두 장비의 "촬영 → 수신" 지연 차이다(수십에서 수백 ms **[추정]**).
- 두 영상에는 소리가 없다고 본다(TRACIN은 ①5.6, EGO는 **[미확인]**). 손뼉도 그림으로 맞춘다.

#### 3.6.2 시각, 부호, 식별자

- **쌍의 정규 방향**은 하나다: `t_T = scale × t_E + offsetSec`. `t_T`, `t_E`는 각 take 안의 초다. `offsetSec > 0`이면 EGO의 0번 frame이 TRACIN slot 0보다 늦다. 값을 키우면 EGO 내용이 늦게 나온다. 세션의 기준이 EGO이면 실행할 때 뒤집는다(`scale' = 1/scale`, `offset' = −offsetSec/scale`). 초기 후보, 잔차, 장비 편향도 모두 이 방향으로 계산한다.
- 화면의 버튼은 "늦추기(+)", "당기기(−)"다. 부호 숫자만 두지 않고 문장을 함께 보인다. 예: 「EGO가 TRACIN보다 50.0 ms 늦게 시작했다 · EGO frame 0 = TRACIN slot 3」. 값은 ms, slot, EGO frame 세 단위로 보이고, frame 수 환산은 나눗셈이 아니라 link의 역변환으로 구한다.
- 긴 EGO take에서는 `t_E = 0`에서 잰 `offsetSec`가 `scale`이나 주기의 작은 변화에 크게 흔들린다. **보이는 값과 비교하는 값은 겹침 구간 가운데에서 평가한다.**
- TRACIN 시각은 `i / 60`이다.
- EGO frame 시각은 등급을 둔다. 낮은 등급이면 세션 표시줄에 경고한다.

| 등급 | 시각 | 식별자 | 쓸 때 |
|---|---|---|---|
| exposure | `frames.csv`의 노출 중간 시각 | capture sequence | `frames.csv`가 있을 때 |
| frame_map | `frame_map.csv`의 수신 시각을 capture sequence에 **구간별**(예: 60초 창) 직선으로 맞춘 값 | capture sequence | 기본 |
| sample | MP4 sample 시각, 없으면 순번 × 공칭 주기 | (영상 파일, sample 번호) | `frame_map.csv`가 없거나 열을 모를 때 |

- take 전체를 직선 하나로 맞추지 않는다. 30 fps 유지가 ②에 적혀 있는 것은 고정 노출과 soft 노출뿐이고 기본값인 자동 노출에는 없다. 창별 기울기가 크게 다르거나 잔차가 반 frame을 넘으면 경고한다.
- sample 등급은 `frame_map.csv`의 스키마를 모르는 지금 바로 쓸 수 있는 경로다. 나중에 스키마가 확인되면 식별자를 capture sequence로 옮긴다.
- 30 fps로 고정하지 않는다. ②의 예에 나오는 `capture_fps: 30.05`는 손으로 쓴 예시 값이라 실제 주기의 근거는 아니다. 실제 주기는 M0에서 잰다.

#### 3.6.3 초기 후보

쌍을 열면 후보를 계산해 **"미확정"**으로 보인다. 순서는 아래와 같고, 후보끼리 0.5초 넘게 다르면 거친 찾기(3.6.4의 분리 상태)부터 하게 한다.

| 순위 | 후보 | 조건 |
|---|---|---|
| 1 | 저장값 | 정렬 기록이 있다 |
| 2 | 형제 take | 같은 EGO take에 이미 맞춘 TRACIN take가 있다. `slot_seq` 간격으로 예측한다 |
| 3 | 캡처 로그 | 캡처 앱이 남긴 기록이 있다(10절). `/api/time`이 적용됐고 왕복 시간이 있다 |
| 4 | 시계 | EGO clock source가 `client`나 `ntp`다. EGO 시각 − (TRACIN `start_wall_ms + rxMs`), 3.2의 1층 |
| 5 | 시작점 맞춤 | 두 take의 시작 시각 차이가 수 초 안이다 |
| 6 | 없음 | 사람이 타임라인에서 놓는다 |

- 시계 후보에는 좁은 ± 숫자를 붙이지 않는다. 지연 편향을 모르는 동안에는 "시계 기준(지연 편향 미보정)"으로만 보인다.
- 사람이 확정한 값과 후보의 차이를 쌍마다 남긴다. 같은 장비 구성에서 이 차이가 일정하면 다음 take의 후보에 더한다(**장비 편향**). 캡처 앱의 시작 시점 보정에도 쓴다.
- 사람이 고른 짝과 값이 늘 우선한다. 수동으로 정한 값은 후보를 다시 계산해도 바뀌지 않는다.

#### 3.6.4 조작

- **활성 쌍.** 재생 위치 아래의 TRACIN take와 EGO take 한 쌍이다. 모든 조작은 이 쌍의 link만 바꾼다. 이미 맞춘 다른 쌍은 움직이지 않는다.
- **상태 셋.** 보기(동기 키가 듣지 않는다), 묶음(재생 위치 하나를 모두 따른다), 분리(소스마다 따로 넘기고 재생한다).
- **분리 → "여기서 맞추기".** 두 화면에 같은 순간을 띄우고 누르면 화면에 실제로 보이는 두 frame 번호로 오프셋을 정한다. 범위 제한이 없다. 비동기 쌍의 기본 도구다. 분리 상태를 버릴 때는 찾아 둔 두 위치를 되살릴 수 있게 남긴다.
- **nudge.** 1 slot(16.7 ms), EGO 1 frame(그 자리의 실제 간격), 1 ms, 100 ms, 1 s, 숫자 직접 입력. 큰 이동은 타임라인의 take 블록을 끌어서 한다. 1 slot을 옮겨도 EGO 그림이 안 바뀔 수 있으므로 「EGO 그림 그대로(frame 601)」처럼 알린다.
- **anchor(동기점).** 같은 사건을 두 소스에서 찍은 쌍이다. 3.6.5.
- **구간 반복.** 현재 위치 앞뒤 0.5초를 느리게 돌리며 nudge한다. 반복 구간은 두 소스를 미리 풀어 두고, 두 패널을 같은 화면 갱신에서 같은 시각으로 그린다. 한쪽이 준비되지 않으면 둘 다 넘기지 않는다. 한쪽 디코드가 늦는 것을 오프셋으로 메우는 일을 막기 위해서다.
- **찾기 보조.** TRACIN motion의 두 손목 사이 거리와 손 속도 곡선, EGO 영상의 frame 간 차이 곡선을 타임라인에 그린다. TRACIN 영상은 손 주변을 확대한다(overlay의 손 상자와 손목 keypoint 기준). 두 화면에서 왼손과 오른손을 같은 색으로 표시한다. 3인칭과 1인칭은 좌우가 반대로 보인다.
- **쌍 목록.** 함께 시작하는 방식에서는 짧은 쌍이 여러 개 생긴다. 쌍마다 상태(미확정, 확정, 짝 없음)를 보이고 다음 미확정 쌍으로 넘어가게 한다. 앞 쌍의 확정값은 다음 쌍의 후보가 된다.
- **되돌리기와 저장.** undo와 redo(이어진 nudge는 한 단계), 초기 후보로 되돌리기, 자동 저장, 저장 안 된 변경 표시.
- **읽을거리.** 소스별로 지금 화면에 실제로 뜬 frame의 번호(slot 번호와 `slot_seq`, EGO 파일과 sample 번호, capture sequence), 오프셋, 방향 문장, 후보와의 차이, clock source, 경고.
- 단축키는 한/영 상태와 무관하게 받고, 글 입력 칸에서는 끈다. 모든 키 동작에 버튼을 둔다.

#### 3.6.5 anchor와 정확도

- anchor는 시각이 아니라 **frame 식별자 쌍**으로 저장한다(TRACIN `slot_seq`, EGO는 3.6.2의 식별자). 오프셋은 거기서 계산한다. EGO 시각 등급이 바뀌어도 다시 풀 수 있다.
- anchor마다 **찍은 방식**을 적는다. "처음 보이는 frame"이면 사건은 그 frame과 바로 앞 frame 사이에 있으므로 양쪽에서 **앞 frame과의 실제 간격의 절반**을 뺀다. 빼지 않으면 평균 약 8 ms 치우친다. "한 순간"(예: 방향이 바뀌는 꼭짓점)이면 빼지 않는다. 한 anchor의 양쪽은 같은 방식이어야 한다.
- anchor에는 **등급**이 있다. 분리 상태의 "여기서 맞추기"와 블록 끌기는 거친 배치이고 오프셋만 정한다. 정지 상태에서 frame을 골라 찍은 것이 정밀 anchor다. 정밀 anchor가 하나라도 있으면 거친 것은 계산에서 빠진다.
- 정밀 anchor가 여럿이면 평균한다. 새 anchor의 잔차가 34 ms를 넘으면 그 자리에서 "새 것만 쓸지, 함께 쓸지"를 묻는다. 순서가 뒤집힌 anchor는 끄고 알린다.
- 찍을 수 없는 자리: 영상 frame이 없는 slot(`videoFrame`이 0xFFFFFFFF이거나 sample 수 이상), EGO의 빠진 frame, 디코드가 끝나지 않은 화면. 바로 앞 frame이 빠진 자리에서는 경고하고 한계를 넓힌다.
- anchor 집합이 바뀌면 그 위에 얹은 미세 조정값은 0으로 되돌린다.
- 정확도: 보정한 anchor 하나의 한계는 ±25 ms(반 slot + EGO 반 frame), 표준편차 약 11 ms다. N개면 √N만큼 준다. 서로 50 ms 넘게 벌어지면 경고한다.
- 남는 계통 오차 **[추정]**: 눈으로 고르는 "처음 보이는 frame"은 노출이 끝나는 시각에서 갈리므로 두 카메라의 노출 시간 차이의 절반이 남는다. 자동 노출로 길게 찍으면 10 ms 안팎일 수 있다.
- `scale`은 1로 둔다. TRACIN take 길이(수 분)에서는 drift가 양자화 오차에 묻힌다. anchor가 3개 이상이면 잔차의 기울기를 보이고, 뚜렷하면 EGO frame 간격 측정을 의심하라고 알린다.
- **확정.** 사람이 "확정"을 눌러야 확정이다. 조건은 정밀 anchor 하나 이상과, anchor에서 2초 넘게 떨어진 다른 사건에서의 확인 한 번이다. 그런 사건이 없으면 "확정(검증 사건 없음)"으로 따로 표시한다. 확정 뒤 값이 바뀌면 확정이 풀린다.

#### 3.6.6 저장과 내보내기

- 쌍마다 **정렬 기록** 하나를 둔다(`alignments/*.align.json`, 프로젝트 폴더 안). take 폴더와 `recordings/`에는 쓰지 않는다. 세션 파일은 이 기록을 가리킨다.
- 담는 것: schema 버전, 양쪽 소스의 식별 값(TRACIN은 `first_slot_seq`와 epoch, EGO는 내용에서 얻은 지문), EGO 시각 등급과 쓴 주기, anchor(식별자, 찍은 방식, 등급, 잔차), `scale`, `offsetSec`, 값을 얻은 방법, 확정 여부, 후보별 값과 확정값과의 차이, 작업자와 시각, 메모.
- 담지 않는 것: 절대 경로, 공칭 fps로 만든 시각, 믿을 수 없는 시계의 절대 시각, 카메라 접속 정보. 마지막으로 연 경로는 PC별 앱 설정에 따로 둔다.
- "값을 얻은 방법"과 "사람이 확인했는가"는 따로 둔다. 확인하지 않은 기록의 내보내기는 기본으로 막는다.
- schema의 major가 더 크면 값을 보여 주기만 하고 재생에 적용하지 않는다. 부호 하나를 잘못 읽으면 조용히 틀린 동기가 된다.
- **대응표 내보내기**: TRACIN slot마다 가장 가까운 EGO frame(파일, sample 번호, capture sequence)과 시간 차이, 그 반대 방향의 표, 그리고 방법과 추정 정확도를 적은 manifest. 시간 차이의 부호는 두 표에서 같다(EGO − TRACIN). 영상과 record 파일은 자르지 않고 식별자 범위만 적는다.

#### 3.6.7 만드는 순서

1. **얇은 정렬기(M0.5).** 영상 패널 둘, sample 등급의 EGO 시각, 분리 상태와 "여기서 맞추기", 1 slot과 EGO 1 frame nudge, 숫자 입력, 방향 문장, 최소 정렬 기록 저장. 3D, 점군, overlay는 없다.
2. **M4.** 활성 쌍과 쌍 목록, anchor와 보정, 초기 후보, 구간 반복, 찾기 보조, 확정, undo, 전체 정렬 기록.
3. **M8.** 대응표 내보내기, 장비 편향 표, schema 올리기.

#### 3.6.8 확인해야 풀리는 것

`frame_map.csv`의 열과 수신 시각의 시계 종류, capture sequence의 성질, EGO 영상의 GOP와 B-frame, 녹화 시작에서 첫 frame까지의 지연, `/api/time` 응답의 `device_time`과 `delta_s`의 뜻, TRACIN `rxMs`가 가리키는 데이터와 원점. 묻는 곳은 12절, 재는 방법은 M0.

---

## 4. 요구사항 [제안]

### 4.1 쓰는 사람과 쓰임새 (가정)

- 수집 담당자가 촬영 직후 두 데이터가 제대로 찍혔고 서로 맞는지 확인한다.
- 데이터를 받는 쪽(내부 연구, 고객)이 motion과 1인칭 영상을 함께 훑어본다.
- 개발자가 take의 무결성, 빠진 구간, 품질 flag를 검사한다.

이 가정이 다르면 우선순위가 바뀐다(12.1의 1번).

### 4.2 기능

| ID | 기능 | 우선 |
|---|---|---|
| F-01 | TRACIN take 열기: 완성, 미완성, 복구 take, 옛/새 원점. ①7.5의 검사 결과 표시 | P0 |
| F-02 | TRACIN 영상을 slot 단위로 정확히 재생. 층별로 켜고 끄는 overlay: skeleton 투영, 윤곽, 상자, COCO keypoint, 손 상자 | P0 |
| F-03 | 3D 뷰: skeleton(좌우 색, 발 접촉, 손 유효 표시), 점군(강도, 높이, 거리 색, 추적 대상 강조), 바닥 격자와 캡처 영역, 센서 위치와 화각 | P0 |
| F-04 | EGO take 열기: take 폴더 또는 `recordings/`. segment를 이어 재생, 왼쪽/오른쪽/나란히 보기, 띠 자르기, 180° 회전 | P0 |
| F-05 | 통합 세션: 겹치는 take 제안, 공통 타임라인, 재생, 정지, 배속, frame 이동, 구간 반복 | P0 |
| F-06 | 수동 프레임 정렬(3.6): 분리 상태와 "여기서 맞추기", nudge, anchor와 보정, 초기 후보, 쌍 목록, 확정, 정렬 기록 저장 | P0 |
| F-07 | 타임라인 레인: presence, `gaps`, `missing`, flags, EGO의 빠진 frame | P0 |
| F-08 | 인스펙터: `take.json`과 `metadata.json` 요약, 현재 slot과 frame의 값 | P0 |
| F-09 | 자동 동기: 자이로와 머리 각속도의 상관, 품질 점수, 검증 그래프 | P1 |
| F-10 | 그래프: IMU 자이로와 가속도, 관절 궤적, 발 접촉 | P1 |
| F-11 | 라이브러리: 폴더를 훑어 take 목록과 겹침 표 만들기 | P1 |
| F-12 | 왜곡 보정해 보기, 화면 배치 저장 | P1 |
| F-13 | 내보내기: 정렬 기록, slot ↔ EGO frame 대응표(3.6.6), 정렬한 관절과 IMU(CSV, NPZ), 검토용 합성 영상 | P1 |
| F-14 | 공간 정합: 3D 뷰의 EGO 카메라 화각, motion을 1인칭 영상에 투영 | P2 |
| F-15 | 카메라 연동: 찾기, 상태, take 목록, 내려받기, 라이브 프리뷰 | P2 |
| F-16 | BVH 내보내기(①6.4 규칙). 앱의 내보내기로 충분하면 뺀다 | P2 |

### 4.3 품질 기준

- **원본 불변.** take 폴더에는 쓰지 않는다. 세션 파일은 따로 둔다.
- **정확성.** 화면의 영상 frame, 자세, 점군이 같은 slot의 것이다. 투영은 기준 구현과 0.5 px 이내.
- **성능.** 두 영상을 함께 재생하면서 UI 60 fps. 정지 상태에서 임의 위치로 갈 때 정확한 frame이 200 ms 안에 나온다. 1시간짜리 EGO take와 30분짜리 TRACIN take를 메모리 4 GB 안에서 다룬다.
- **견고성.** 모르는 field와 파일은 무시한다. 손상된 chunk는 그것만 버린다. 읽다가 멈추지 않고 무엇을 못 읽었는지 보고한다.
- **오프라인.** 네트워크 없이 동작하고 데이터를 밖으로 보내지 않는다. 1인칭 영상에는 사람과 작업장이 찍힌다.
- **플랫폼.** Windows 11 우선. HEVC 하드웨어 디코드가 되는 GPU가 필요하다.

---

## 5. 아키텍처

### 5.1 기술 선택

| 영역 | 선택 | 이유 |
|---|---|---|
| 언어, UI | TypeScript, React, Vite | 타임라인, 인스펙터 같은 데이터 UI를 빨리 만든다 |
| 셸 | Electron | Chromium이 고정돼 코덱 동작이 PC마다 달라지지 않는다. 로컬 파일을 자유롭게 읽는다. 카메라 HTTP를 main 프로세스에서 부르면 브라우저의 CORS와 cross-site 제약(② Security)에 걸리지 않는다. 필요하면 ffmpeg를 함께 넣는다 |
| 영상 | WebCodecs `VideoDecoder` + MP4 sample 색인(기존 demux 라이브러리를 M0에서 평가하고, 맞지 않으면 직접 작성) | sample 번호 단위의 정확한 seek, 색 공간 직접 지정 |
| 3D | three.js(WebGL2) | world가 오른손, y 위라서 변환 없이 맞는다 |
| 압축 | libzstd의 wasm 빌드, worker에서 | checksum 검증, 옛 take의 streaming 풀기 |
| 그래프 | canvas 기반 경량 차트 | 300 Hz IMU를 긴 구간으로 그린다 |
| 상태 | 가벼운 store + 명령형 Transport | 재생 루프를 React 렌더와 떼어 놓는다 |
| 시험 | Vitest. 기준값은 Python 참조 parser로 만든다 | 두 구현을 서로 맞춰 본다 |
| 검증 도구 | Python 3.11+, numpy, zstandard, opencv-python, ffmpeg | ①의 참조 도구와 같은 환경 |

검토한 다른 길:

| 대안 | 좋은 점 | 택하지 않은 이유 |
|---|---|---|
| Python + Qt | 참조 parser를 그대로 쓴다. 시작이 빠르다 | 두 HEVC 영상의 정확한 동시 재생과 매끄러운 UI가 어렵다. 배포가 번거롭다 |
| Unity | 캐릭터에 입혀 보이기 좋다 | fragmented HEVC를 frame 단위로 푸는 것과 데이터 UI가 약하다 |
| Tauri | 가볍다 | Windows는 WebView2, macOS는 WKWebView라 코덱 동작이 갈린다 |
| 순수 웹앱 | 설치가 없다 | 카메라 연동이 막힌다(origin allowlist와 HTTPS → HTTP 제약). 코어를 웹 표준으로 짜 두면 나중에 재생 전용 웹 빌드는 낼 수 있다 |

MOVIN-App-Lite에 재사용할 take reader나 3D 뷰가 있으면 이 선택은 다시 본다(12.1의 6번).

### 5.2 폴더 구조 [제안]

```
MOVIN-SixthSense-Viewer/
├─ PLAN.md
├─ docs/                # 실측 노트(EGO_TAKE_NOTES.md), 결정 기록
├─ src/
│  ├─ core/             # UI 없는 로직. Node와 브라우저 공용, 단위 시험 대상
│  │  ├─ io/            # RandomAccessSource(File, fs), LRU
│  │  ├─ tracin/        # take.json, slots.idx, chunks.idx, record, motion FK, points, overlay, 검사
│  │  ├─ ego/           # take 인식, metadata, calibration(KB), frame_map, gaps, imu/frames csv
│  │  ├─ media/         # MP4 sample 색인, WebCodecs 디코더, frame cache
│  │  ├─ timeline/      # Session, Source, ClockLink, Transport
│  │  └─ sync/          # 신호 추출, 상관, drift, 장착 회전
│  ├─ workers/          # io, video, analysis
│  └─ app/              # React UI: 패널, 타임라인, 3D, overlay, 그래프
├─ electron/            # main, preload, 카메라 HTTP client
├─ tools/py/            # 기준값 생성, 동기 프로토타입
└─ tests/fixtures/      # 작은 fixture만. 큰 데이터는 저장소 밖
```

### 5.3 데이터 모델

```ts
interface Session {
  sources: Source[];          // TRACIN take, EGO take(기기별)
  reference: SourceId;        // 기준 시간축을 주는 소스
  links: ClockLink[];         // 소스 → 기준 시각 변환
  mounts: MountCalib[];       // (선택) EGO 기기의 머리 장착 변환
}
interface Source {
  id: SourceId; kind: 'tracin' | 'ego'; path: string; label: string;
  range: [number, number];    // 자기 시계에서의 시작과 끝 (s)
}
interface ClockLink {             // 실행용. 정규 방향의 정렬 기록(3.6.6)에서 만든다
  from: SourceId; scale: number; offsetSec: number;
  method: 'manual' | 'signal' | 'clock' | 'capture_log' | 'sibling' | 'start';
  confirmed: boolean;             // 사람이 확인했는가
  residualRmsMs?: number;         // manual: anchor 잔차
  score?: number;                 // signal: 상관 품질
}
interface SyncAnchor {
  tracinSlotSeq: number;
  ego: { captureSeq?: number; file?: string; sample?: number };
  pick: 'first_visible' | 'instant';   // 찍은 방식. 반 frame 보정 여부를 정한다
  grade: 'coarse' | 'fine';
  evidence: 'video' | 'motion';        // 무엇을 보고 찍었나
  enabled: boolean; residualMs?: number;
}
```

- 모든 link의 시각은 take 안의 초다. `Source.range`는 `[0, 길이]`이고, 절대 시각은 소스에 따로 둔다(TRACIN은 `first_slot_seq`, EGO는 믿을 수 있을 때만 첫 frame의 카메라 시각).

- 세션 시간은 세션 원점 기준의 초(float64)다. 절대 ns는 2⁵³을 넘으므로 파일 경계에서만 BigInt로 다루고 곧바로 상대 시간으로 바꾼다.
- 소스마다 track(영상, motion, 점군, overlay, IMU)을 내고, track은 "시각 → 번호", "번호 → 값", "번호 → 있음/없음" 세 가지를 답한다. 20 Hz track은 같은 sweep의 값을 돌려준다.
- 세션 파일(`*.session.json`)에는 소스 참조, 기기별 이름과 회전 설정, 정렬 기록(3.6.6)의 참조, `mounts`, 화면 상태를 담는다. 버전 번호를 둔다. 절대 경로는 PC별 앱 설정에 둔다.

### 5.4 재생과 그리기

- Transport가 세션 시각을 쥔다. 재생 중에는 화면 갱신마다 시각을 올리고, 패널은 그 시각의 데이터를 받아 그린다.
- **표시 규칙.** 재생 중에는 "시각 t 이하의 가장 새 frame"을 보인다. 디코더가 늦으면 frame을 건너뛰고 Transport는 멈추지 않는다. **정지와 frame 걸음에서는 "가장 가까운 frame"**을 보이고 정확한 frame이 나올 때까지 푼다. 정지 상태에서 "t 이하" 규칙을 쓰면 slot 단위로 넘기며 맞출 때 EGO가 평균 약 17 ms 치우치고, 보정한 anchor로 맞춘 쌍이 화면에 함께 나오지 않는다. 대응표 내보내기(3.6.6)도 같은 규칙이다.
- 정지 상태의 재생 위치는 세션에서 가장 촘촘한 격자(TRACIN slot)의 frame 시각에 둔다. 30 fps와 60 Hz가 정확히 2:1이면 EGO frame 시각이 slot 경계에 걸리므로, 경계에서는 뒤 frame을 고르고 "여기서 맞추기" 직후 화면의 쌍이 바뀌지 않는 것을 시험한다.
- anchor로 이동할 때는 Transport 시각을 거치지 않고 저장된 두 frame을 직접 보인다.
- 타임라인의 presence 레인과 구간 반복의 경계도 같은 구간 규칙으로 그린다.
- TRACIN 영상 위의 overlay는 CPU에서 투영해 2D canvas에 그린다(관절 55개, 윤곽은 사람당 최대 128점). 점군을 영상에 겹칠 때는 vertex shader에서 투영한다.
- EGO 영상은 shader에서 띠를 잘라 내고 눈을 나누고 회전한다.
- `VideoFrame`은 다 쓰면 곧 닫는다. 디코더 queue와 cache의 크기에 상한을 둔다.

---

## 6. 화면 구성 [제안]

```
+--------------------------------------------------------------------+
| Session bar: sources, device labels, sync status                   |
+------------------------+------------------------+------------------+
| 3D view                | TRACIN video           | Inspector        |
|  skeleton, points,     |  + skeleton / contour  |  take.json       |
|  floor, sensor,        |  + keypoints           |  metadata.json   |
|  (ego camera frustum)  +------------------------+  current slot    |
|                        | EGO video (L / R / SBS)|  flags, presence |
|                        |  (+ projected joints)  |  calibration     |
+------------------------+------------------------+------------------+
| Plots: gyro / accel, head angular speed, foot contact, sync check  |
+--------------------------------------------------------------------+
| Timeline: transport, time / slot / frame ruler, lanes, offset tool |
+--------------------------------------------------------------------+
```

- MVP는 고정 배치로 시작하고, 패널을 떼고 붙이는 기능은 P1(F-12)로 미룬다.
- 타임라인 레인은 위에서부터 TRACIN 영상, motion, 점군, overlay, 품질 flag, EGO frame(기기별), 세션 안의 다른 take 블록 순서다.
- 동기 상태는 늘 보인다: 활성 쌍, 방법, 확정 여부, 오프셋 값과 방향 문장, 후보와의 차이, EGO 시각 등급과 clock source, 경고.
- 정렬할 때는 EGO를 한쪽 눈만 크게 보이고(띠 자르기, 기기별 180° 회전 적용), 두 패널에 지금 뜬 frame의 번호를 겹쳐 보인다. 그림의 "offset tool" 자리에 3.6.4의 조작 묶음이 들어간다.

---

## 7. 단계별 계획

규모는 한 사람 기준의 대략이고, 샘플과 도구가 제때 온다는 가정이다 **[추정]**.

### M0. 준비와 실측 (약 1주)

- 개발 환경을 갖춘다: Node.js LTS, pnpm, Python 3.11+, ffmpeg, git 저장소 시작(부록 C).
- 샘플을 모은다(12.2, 12.3): TRACIN take(옛 원점, 새 원점, 영상 포함), 저장소의 fixture take와 `tools/take-parser/`, EGO take 폴더 통째로, **두 장비로 동시에 찍은 쌍**, 가능하면 `imu.csv`와 `frames.csv`.
- EGO take를 실측해 `docs/EGO_TAKE_NOTES.md`에 적는다: 영상 크기, 띠 폭, 눈 순서, GOP, MP4 종류, 색 태그, `metadata.json`과 `frame_map.csv`와 `encode_gaps.json`의 스키마, calibration 관례.
- 기술을 검증한다: Electron에서 WebCodecs로 두 영상을 함께 풀기, sample 번호로 정확히 seek하기, 색 비교.
- 동기가 될지 미리 본다(Python): 쌍 샘플에서 머리 각속도와 자이로의 상관 봉우리가 뚜렷한가.
- 수동 정렬의 전제를 잰다: `frame_map.csv`의 열과 수신 시각의 시계 종류, capture sequence의 간격, 자동 노출에서의 frame 간격, 녹화 시작에서 첫 frame까지의 지연(prewarm 유무), EGO 영상의 GOP와 B-frame.
- 참값을 만든다: ms 단위로 바뀌는 숫자나 점멸 무늬를 띄운 화면을 두 카메라로 함께 찍는다. 수동 정렬의 오차와 시계 후보의 치우침을 이것으로 잰다.

**완료 기준.** 실측 노트가 채워졌다. 두 영상이 한 창에서 frame 단위로 넘어간다. 색 차이 평균이 1/255 이하다. 12.1의 결정이 내려졌다.

### M0.5. 얇은 정렬기 (며칠) — M1보다 먼저

- 3.6.7의 1번이다. 영상 패널 둘과 오프셋 하나로, 팀이 찍는 쌍을 바로 맞추고 값을 남긴다.
- TRACIN은 `slots.idx`만 읽어 slot ↔ sample을 정한다. EGO는 한쪽 눈 자르기와 180° 회전, sample 등급의 시각을 쓴다.
- 부호 시험용 합성 쌍을 만든다: TRACIN `video.mp4`에서 slot 37부터 한 장 걸러 뽑은 30 fps 영상을 EGO 자리에 넣으면 참값이 `offsetSec = 37/60`이다.

**완료 기준.** 합성 쌍에서 "여기서 맞추기"가 참값을 낸다. 방향 문장과 늦추기/당기기의 부호가 맞다. 실제 쌍 하나를 맞춰 저장하고 다시 열면 같은 두 frame이 나온다.

### M1. TRACIN reader (약 1주)

- `take.json`, `slots.idx`, `chunks.idx`, record(zstd), motion(FrameInfo, 6D → 행렬, FK), points, overlay.
- ①7.5의 검사, 미완성 take 읽기, 옛/새 원점 판별과 새 원점으로 통일.

**완료 기준.** 8.1의 기준값이 모두 맞는다. Python 참조 parser와 관절 위치 차이가 1e-5 m 이하다. 끝을 잘라 만든 미완성 take를 오류 없이 읽는다.

### M2. TRACIN 뷰어 (약 2주)

- 영상 패널(slot 단위 재생, overlay 층), 3D 뷰, 타임라인(레인, 재생 컨트롤), 인스펙터.

**완료 기준.** 8.2의 투영 기준을 만족한다. 대상 PC에서 60 fps로 재생하는 동안 frame을 떨어뜨리지 않는다. 레인이 `take.json`의 `missing`, `gaps`와 일치한다.

### M3. EGO reader와 뷰어 (약 1.5주)

- take 폴더와 `recordings/` 인식, segment 색인과 이어 재생, `frame_map`과 `encode_gaps`로 frame ↔ 시각.
- 왼쪽/오른쪽/나란히 보기, 띠 자르기, 180° 회전, 메타와 calibration 패널, `imu.csv` 그래프.

**완료 기준.** segment 경계를 끊김이나 중복 없이 넘는다. 재생한 frame 수가 `frame_map.csv`의 행 수와 같다. 빠진 frame이 레인에 보인다. 1시간짜리 take를 끝까지 넘겨도 메모리가 계속 늘지 않는다.

### M4. 통합 세션과 수동 정렬 (약 2.5주) — 여기까지가 MVP

- 세션 모델, 겹침 계산과 짝 제안, 공통 Transport, 세션 파일.
- 3.6의 수동 정렬: 활성 쌍과 쌍 목록, anchor와 보정, 초기 후보, 구간 반복(두 패널 동시 표시 보장), 찾기 보조 곡선, 확정, undo, 정렬 기록.
- 캡처 로그와 시계 후보는 자료가 있을 때만 쓰는 조건부 기능이다. 필수 경로는 "후보 없음에서 손으로 맞추기"다.

**완료 기준.** 후보 없이 연 쌍을 손으로 맞춘 뒤 두 영상과 3D가 함께 재생되고 함께 이동한다. 닫았다 열어도 같은 두 frame이 나온다. 합성 쌍을 느린 구간 반복으로 돌릴 때 두 패널의 frame 번호 차이가 늘 참값과 같다. 기준을 EGO로 바꿔도 같은 (slot, EGO frame) 쌍이 나온다. TRACIN만 있는 세션, EGO만 있는 세션도 동작한다.

### M5. 자동 동기 (약 1.5주, IMU 필요)

- 신호 추출, 상관, drift, 품질 점수, 검증 그래프, 시계가 틀린 take의 위치 찾기.

**완료 기준.** 쌍 샘플에서 자동 오프셋이 기준값과 ±1 slot(16.7 ms) 안이다. 비교는 겹침 구간 가운데에서 한다. 기준값은 M0의 물리 참값이거나, 보정한 정밀 anchor 6개 이상(양 끝 포함)으로 만든 수동 값이어야 한다. anchor 하나의 수동 값은 한계가 ±25 ms라 기준이 못 된다. 움직임이 부족한 구간에서는 낮은 점수를 내고 수동 정렬을 요청한다.

### M6. 공간 정합 (선택, 약 2주)

- 장착 회전 풀기, 3D 뷰의 EGO 카메라 화각, motion → 1인칭 영상 투영, 손 조정 UI.

**완료 기준.** 표본 frame들에서 투영한 손목이 화면의 손목 근처에 온다. 허용 오차는 TRACIN의 정확도를 본 뒤 정한다.

### M7. 카메라 연동 (선택, 약 1.5주)

- 찾기(`10.42.0.1`, `ego-<id>.local`, IP), 상태, take 목록, 끝난 take 내려받기, 라이브 프리뷰(부록 A).

**완료 기준.** 실제 카메라의 핫스팟에서 take를 내려받아 바로 연다. 녹화 중이거나 저장 중인 take는 받지 않는다. 카메라 상태를 바꾸는 호출이 없다.

### M8. 내보내기와 마감 (약 1주)

- 정렬 데이터 내보내기, 검토용 영상, 설치 파일, 사용 설명, 성능 다듬기.

**합계.** MVP(M0–M4) 약 8.5주, 전체 약 14.5주. 수동 정렬 자체는 M0.5에서 먼저 쓸 수 있다. M5와 M6은 6thSense 도구가 늦으면 밀린다. M7은 다른 단계와 독립이라 순서를 바꿔도 된다.

---

## 8. 검증 계획

### 8.1 TRACIN reader 기준값 (①9.1, fixture `take_20261127-050342`)

| 항목 | 기대값 |
|---|---|
| slot 수, 범위 | 2114, `slot_seq` 107743405247 .. 107743407360, `duration_ms` 35233 |
| presence 개수 | image 1863, motion 1797, overlay 621, points 705, motion_empty 66 |
| `chunks.idx` | zstd frame 101개. 첫 항목: stream 1, record 13개, sweep 35914468415..35914468419, 압축 25721 B, 원본 52312 B |
| `slots.idx` 첫 항목 | `frameTimeNs` 1795723420781470860, `rxMs` 24, `videoFrame` 0, target 1, epoch 46, flags 0x01b1, sub 2, presence 0x03 |
| 첫 motion record | payload 4004 B, state 4, Entity 위치 (0.03483, 1.11631, −2.26017) |
| FK world | Hips (0.0309, 0.8488, −2.2077), Head (0.0239, 1.4281, −2.4388), RightToeBase (0.2067, 0.0400, −2.1663), LeftToeBase (−0.1947, 0.0420, −2.1178) m |
| 발 접촉 | 왼발 1.0025, 오른발 1.0009 (화면에는 [0, 1]로 자른 값) |
| 자세 없는 slot | 317개 (빠진 251 + MotionEmpty 66) |
| 첫 overlay record | sweep 35914468416, payload 478 B, 사람 1명(track 1, 고리 1개 45점), HasPose |
| 점군(꼬리 파일) | sweep 35914469100, 26982점, frame 1, 첫 점 (723, 680, 15) mm, intensity 2 |
| 원점 판별 | `floor_T` 이동 (0, 0.7452, 0) → 옛 원점 |

fixture의 점군은 꼬리 조각만 있으므로(`points.tail.bin.zst`, 원본 byte 86,499,068부터) 시험용 reader는 "이 파일을 이 offset에 대 준다"는 선택을 받아야 한다.

### 8.2 투영과 색 (①9.2, `take_20261129-170855`)

- slot 1: Head world (−0.002, 1.434, −2.251) m → (880.1, 360.3) px. 허용 ±0.5 px.
- overlay: 상자 (779.5, 317.8, 1019.5, 1023.6), 코 keypoint (894.3, 393.1).
- 색: full range BT.601 기준과의 평균 차이 1/255 이하. 태그를 따라 풀면 8.3/255 어긋난다는 것이 틀린 구현의 표지다.
- 참조 그림 `overlay_skeleton_slot1.jpg`와 겹쳐 눈으로 확인한다.

### 8.3 EGO

- frame 수: `metadata.json`의 frame 수 = `frame_map.csv` 행 수 = 각 segment의 sample 수 합.
- capture sequence에서 `frame_map`과 `encode_gaps`가 서로 겹치지 않고 빈틈없이 덮는다.
- 눈 분리: calibration의 `image_size`와 잘라 낸 영역의 크기가 같다. 왼쪽과 오른쪽은 가까운 물체의 시차 방향으로 확인한다.

### 8.4 동기

- 기준값: M0에서 화면 숫자나 점멸 무늬를 두 카메라로 함께 찍어 만든 물리 참값이 1순위다. 사건으로 만들 때는 손뼉처럼 "처음 보이는 frame"이 분명한 것을 쓰고 3.6.5의 보정을 적용한다. 끄덕임의 꼭짓점은 "한 순간" 방식으로 찍는다.
- 수동 정렬 자체의 시험: 합성 쌍(M0.5)에서 부호, 방향 문장, "여기서 맞추기" 뒤 화면의 쌍이 유지되는지, 기준 소스를 바꿔도 같은 쌍이 나오는지, 정확히 2:1인 frame rate에서의 경계 처리, 빠진 frame 위에서 anchor가 거절되는지를 본다.
- 두 사람이 같은 쌍을 따로 맞춘 값의 차이를 잰다. 판정 기준(어느 frame을 "처음 보이는 frame"으로 고르는가)을 예시 그림 한 장으로 정해 둔다.
- 자동 결과를 기준값과 비교한다. take를 반으로 나눠 따로 구한 오프셋이 서로 맞는지 본다.
- 일부러 틀린 짝을 넣어 품질 점수가 낮게 나오는지 본다.

### 8.5 성능

- 대상 PC에서 두 영상을 함께 재생할 때의 frame 떨어뜨림 비율, seek 응답 시간, 메모리 상한을 잰다.
- 개발 PC보다 낮은 사양(내장 그래픽만 있는 노트북)에서도 한 번 잰다.

---

## 9. 위험과 대응

| 위험 | 영향 | 대응 |
|---|---|---|
| 6thSense 오프라인 도구를 못 받는다 | IMU가 없어 자동 동기와 공간 정합이 막힌다 | 가장 먼저 요청한다. 대안 순서: 띠 형식을 받아 직접 풀기 → 영상 optical flow → 수동 정렬만(3.6, 이미 주된 방법이다) |
| EGO 시계를 믿을 수 없다(`restored`, `unsynced`, 수 초 오차) | 시계만으로는 짝을 못 찾는다 | clock source를 화면에 보인다. 수동 지정을 늘 열어 둔다. M5에서 신호로 찾는다. 수집 절차를 권고한다(10절) |
| EGO 사이드카 스키마와 화소 배치를 모른다 | EGO reader 설계가 흔들린다 | M0에서 실측한다. 모르는 field를 무시하는 reader로 짠다 |
| PC가 HEVC 하드웨어 디코드를 못 한다 | 재생이 안 된다 | 시작할 때 검사해 알린다. 대안으로 ffmpeg로 H.264 proxy를 만든다(Electron에서만) |
| 디코더가 색 공간 지정을 따르지 않는다 | 옛 take가 허옇게 보인다 | YUV 평면을 받아 shader에서 변환한다. M0에서 확인한다 |
| TRACIN 머리 자세의 정확도가 부족하다 | 상관 봉우리가 흐리다. 투영이 크게 어긋난다 | M0에서 미리 본다. 동기용 동작을 권고한다(10절). M6은 선택으로 두고 기대 수준을 낮게 잡는다 |
| 데이터가 크다(EGO take 7 GB 이상, 점군 초당 3.8 MB) | 메모리 부족, 느린 열기 | 색인으로 필요한 부분만 읽고 LRU로 버린다. 통째로 읽지 않는다 |
| 형식이 바뀐다(TRACIN `format_version`, EGO firmware 자동 갱신) | reader가 깨진다 | 두 쪽 다 field를 더할 뿐이라는 약속이 있다. 모르는 것은 무시하고 버전은 경고만 한다 |
| 함께 시작해도 초 단위로 어긋난다(EGO 녹화 시작 지연을 모른다) | "몇 frame만 손보면 된다"는 기대가 깨진다 | 수동 도구가 초 단위 탐색을 한다(3.6.4). 시계 후보와 캡처 로그로 출발점을 좁힌다. M0에서 시작 지연을 잰다 |
| EGO frame 간격이 일정하지 않다(자동 노출) | 한 곳에서 맞춘 값이 다른 곳에서 어긋난다 | 구간별 시각 모델과 경고(3.6.2). 겹침의 처음과 끝에서 확인한다. 고정 노출을 권고한다(10절) |
| 재생 중 한쪽 디코드가 늦다 | 표시 지연을 오프셋으로 잘못 메운다 | 판정은 정지 상태와 미리 풀어 둔 구간 반복에서만 받는다(3.6.4) |
| 밴드를 고쳐 써서 장착 변환이 바뀐다 | 공간 정합이 중간부터 어긋난다 | take마다, 필요하면 구간마다 구한다. 잔차가 커지면 알린다 |
| ①의 알려진 모호점(①7.4) | 속도 field, `coord_space 1`, `OverlayPose`의 주인 | 속도는 위치를 미분해 쓴다. `coord_space`가 0이 아니면 그리지 않는다. keypoint는 추적 대상의 것으로 보되 track이 바뀌는 순간은 표시한다 |

---

## 10. 참고: 수집 쪽 메모 (이 계획의 범위 밖)

**이 계획은 뷰어만 다룬다.** 이 절은 수집 담당에게 넘길 참고 메모이고, 뷰어의 어떤 단계도 여기에 기대지 않는다. 캡처 로그나 손뼉이 없어도 뷰어는 3.6의 수동 정렬로 동작해야 한다.

1. 카메라 전원을 켠 뒤 **TRACIN 녹화 기기와 같은 기기로** 한 번 접속해 시각을 맞춘다. 버튼만 눌러 찍으면 시각을 믿을 수 없다.
2. **TRACIN take마다** 처음과 끝에 **손뼉 3번**을 넣는다(수동 정렬용). 센서를 정면으로 보고 배에서 가슴 높이에서, 두 손이 1인칭 화면에 들어오게 친다. 간격은 짧게, 길게로 달리해(짝, 짝, 쉬고, 짝) 다른 동작과 구별되게 한다. 시작 뒤 3초쯤 기다렸다 친다(EGO의 첫 frame이 늦을 수 있다). 끝의 손뼉은 EGO frame 시각이 맞는지의 검산이다. 손뼉이 안 되는 작업이면 녹화 기기 화면의 흑백 전환을 두 카메라에 함께 비춘다.
   자동 동기(M5)와 장착 회전(M6)까지 쓰려면 고개를 2–3번 끄덕이고 2–3번 가로젓는 동작도 넣는다.
3. take 도중에 밴드와 카메라 각도를 건드리지 않는다. 노출과 화이트밸런스도 바꾸지 않는다(②).
4. SD 카드를 포맷하기 전에 `recordings/`를 PC에 복사해 둔다(③의 절차는 업로드 뒤 포맷이 필수다).
5. 어느 TRACIN take가 어느 EGO take와 짝인지 적어 둔다(아래 캡처 로그). `take_context`에 넣는 방법은 6thSense에 쓰임을 물은 뒤 정한다. 잘못된 `take_context`는 녹화 시작을 막는다(②).
6. 사건을 찍을 때는 고정 노출이 낫다. 자동 노출은 손뼉이 번지고 frame 간격이 변할 수 있다 **[추정]**. take 도중에는 바꾸지 않는다.

**함께 시작하는 기능을 캡처 앱에 넣을 때 [제안].** 근거는 ②의 녹화 절과 `POST /api/time`, `POST /api/record/start` reference다.

1. `/api/time`의 응답을 받은 뒤에 `record/start`를 보낸다. 병렬로 보내지 않는다.
2. `epoch_ms`는 ms 해상도로 보낸다. ②의 curl 예(`date +%s000`)를 그대로 쓰면 초 아래가 잘려 카메라 시계가 최대 1초 늦는다.
3. HTTP 200만 보지 않는다. 본문의 `ok`, `applied`, `started`, `warnings`를 본다. 카메라가 이미 NTP 시각이면 `applied: false`이고 카메라 시계가 녹화 기기와 다를 수 있다. `started: false`면 이미 돌던 take를 넘겨받은 것이다.
4. EGO take 이름은 응답의 `name`만 쓴다. 조립하지 않는다(같은 초에 시작하면 `_1`이 붙는다).
5. EGO를 먼저 시작해 응답을 본 뒤 TRACIN을 시작한다. EGO가 거절하면 TRACIN take를 만들기 전에 안다. 멈출 때는 TRACIN 다음에 EGO를 `expected_rec_name`과 함께 멈춘다. 다음 시작은 `/api/status`의 `recording`, `rec_stopping`, `record_finalizing`이 모두 false가 된 뒤에 한다.
6. **캡처 로그**를 take 폴더 밖에 남긴다: TRACIN take 이름, EGO `device_id`와 take 이름, 호출마다 보낸 시각과 받은 시각(`start_wall_ms`와 같은 시계의 ms), 응답 원문. 뷰어는 이것으로 짝을 찾고 초기 후보를 낸다. `/api/status` 원문을 통째로 넣지는 않는다(망 이름과 IP가 들어 있다).
7. 동기 흐름 중에는 다른 기기나 브라우저를 카메라에 붙이지 않는다. 다른 client도 시계를 보낼 수 있다.
8. 이 호출은 브라우저 페이지가 아닌 곳(native, Node, Electron main)에서 보낸다. firmware 1.8.20부터 다른 origin의 페이지가 보낸 요청은 403이다.

`/api/time` 응답의 `device_time`과 `delta_s`가 정확히 무엇인지는 ②에 정의가 없다 **[미확인]**. 확인되기 전에는 이 값으로 시계 차이를 계산하지 않는다.

---

## 11. 범위 밖

- 카메라 상태를 바꾸는 일: 녹화 시작과 정지, take 삭제, 카드 포맷과 지우기, Wi-Fi 설정, 노출과 화이트밸런스. 필요해지면 따로 계획한다.
- 6thSense 클라우드 업로드를 제어하는 일.
- TRACIN 센서의 실시간 stream 보기(자료에 프로토콜이 없다).
- IMU 띠 디코더를 직접 만드는 일(형식이 공개되지 않았다).
- 촉각 장갑 데이터, 스테레오 깊이 계산, 1인칭 영상의 손 추적.
- `capture.egoc`(raw container) 재생. 열면 "카메라에서 encode가 필요하다"고 안내한다.

---

## 12. 결정, 확인, 요청 사항

### 12.1 결정이 필요한 것 (계획이 여기에 달려 있다)

| # | 질문 | 이 문서의 가정 |
|---|---|---|
| 1 | 주로 누가 무엇을 하려고 쓰나(수집 QA, 납품물 검토, 시연) | 수집 QA와 데이터 검토 |
| 2 | 배포 형태와 운영체제 | Windows 데스크톱 앱. macOS는 나중 |
| 3 | 녹화본 재생만인가, 카메라 연동(내려받기, 라이브)까지인가 | 재생 우선, 연동은 선택(M7) |
| 4 | 공간 정합(관절을 1인칭 영상에 투영)이 필요한가 | 선택(M6) |
| 5 | 한 세션의 EGO 카메라는 몇 대이고 어디에 다나. 장갑 데이터가 있나 | 머리에 1대, 장갑 없음. 구조는 여러 대를 받는다 |
| 6 | MOVIN-App-Lite의 기술 스택과 재사용할 코드(take reader, 3D 뷰)가 있나 | 없다고 보고 새로 만든다 |

6번에 대한 단서: `take.json`의 codec 문자열(`hvc1.1.6.L150.B0`)과 MP4 timescale 57,600은 웹 계열 인코더에서 흔한 값이다 **[추정]**. 앱이 웹 기술이면 reader와 3D 코드를 함께 쓸 여지가 있다.

### 12.2 MOVIN 내부에 확인할 것

- 샘플 take: 새 원점과 옛 원점 각각, 영상 포함. 저장소의 fixture take와 `tools/take-parser/`.
- 센서 PTP 시계가 실제 UTC와 어떻게 맞춰지는가. 녹화 기기 시계와의 관계.
- Head bone의 축 방향 정의와 머리 회전의 정확도(동기와 공간 정합의 전제).
- EGO 데이터를 어떤 경로로 받는가(SD 카드 복사, 카메라에서 직접, 6thSense 클라우드).
- 수동 정렬과 초기 후보에 필요한 것:
  - `rxMs`는 영상과 motion 가운데 무엇의 도착 시각이고 원점이 `start_wall_ms`인가. `out_realtime_ns`는 `frameTimeNs`와 같은 시계인가. `frameTimeNs`는 노출의 시작, 중간, 끝 중 어디인가.
  - 센서의 `slot_seq` 격자가 take 사이와 센서 재시작 사이에 이어지는가(형제 take 예측의 전제).
  - 캡처 앱은 어느 기기에서 돌고 그 기기가 센서와 카메라에 함께 닿는 망 구성은 무엇인가. 한 번 시작할 때 EGO take가 하나씩 생기는가, 긴 EGO take 하나를 계속 돌리는가.
  - 캡처 로그(10절)를 남길 수 있는가. 어디에 두는가.
  - 대응표를 받아 쓰는 쪽은 누구이고 어떤 형식과 정확도가 필요한가. 필요한 정확도가 EGO 1 frame(33 ms)인가 그보다 잘아야 하는가.

### 12.3 6thSense에 요청할 것

- **오프라인 도구**(`imu.csv`, `frames.csv`를 만드는 것) 또는 IMU 띠의 형식.
- **샘플 take 폴더 통째로**, 가능하면 TRACIN과 동시에 찍은 것.
- 사이드카 스키마: `metadata.json`(시각과 clock anchor 관련 field), `frame_map.csv`, `encode_gaps.json`, `take_start.json`, `take_manifest.json`.
- 영상의 화소 배치: 띠 폭, 눈 순서, 녹화 파일의 해상도와 GOP.
- calibration 관례: `stereo.R`, `stereo.T`의 방향, `camera_to_imu`가 실측인지 추정인지.
- 센서 시각을 실제 시각으로 바꾸는 방법(clock anchor를 쓰는 법).
- `take_context`에 사용자 정의 field를 넣을 수 있는가. `episode.task_id`에 짝 식별자를 넣어도 되는가.
- 수동 정렬에 필요한 것:
  - `POST /api/record/start`에서 첫 녹화 frame까지 걸리는 시간. 응답은 첫 frame 앞에 오는가 뒤에 오는가. prewarm이 줄여 주는가.
  - `/api/time` 응답의 `device_time`과 `delta_s`의 정의. 카메라가 `epoch_ms`를 적용할 때 전송 지연을 보정하는가. `phone_time`이 카메라 시계를 옮기는가.
  - capture sequence는 빠진 frame에서도 세는가, 한 바퀴 도는 폭이 있는가. 자동 노출에서 frame 간격이 일정한가. B-frame이 있는가. 영상에 소리가 있는가.
  - 현장 Wi-Fi에서 NTP가 take 도중에 카메라 시계를 옮길 수 있는가.
- 클라우드에 올린 take와 처리 결과를 받는 방법.
- (M7을 할 경우) 시뮬레이터 저장소(`harness/ego_sim_server.py`) 접근, API token을 쓰는지.

---

## 부록 A. 뷰어가 쓰는 EGO API (M7)

| 용도 | 호출 | 주의 |
|---|---|---|
| 카메라 확인 | `GET /api/status` | token 없이 된다. `device_id`가 찾는 기기인지 확인한다. timeout 2–3초 |
| 기능 확인 | `GET /api/capabilities` | 부팅 직후 첫 호출은 오래 걸린다. timeout 60초 |
| take 목록 | `GET /api/recordings` | 최신 50개뿐이고 페이지가 없다. `in_progress`는 제외한다 |
| take 통째로 | `GET /recordings/{name}` | 압축하지 않은 ZIP stream이고 `Content-Length`가 없다. 디스크에 바로 쓴다. `frame_map.csv`와 `encode_gaps.json`이 들어 있다 |
| 파일 하나 | `GET`, `HEAD /recordings/{name}/{file}` | `.mp4`만 Range를 받는다(`bytes=a-b`, `bytes=a-`). `HEAD`로 크기를 먼저 본다 |
| 묶음 ZIP | `GET /recordings/{name}/bundle.zip` | timing 사이드카가 빠져 있어서 쓰지 않는다 |
| 프리뷰 | `GET /stream`, `POST /api/preview/prewarm` | MJPEG. 전체 약 12 fps(녹화 중 5 fps)를 보는 사람끼리 나눈다. `preview_live.available`이 정확히 `true`일 때만 `?scale=960` |
| 현재 calibration | `GET /api/calibration` | take를 처리할 때는 take 안의 `calibration.json`을 쓴다 |

공통 규칙:

- 주소는 IP나 `ego-<id>.local`만 쓴다. firmware 1.8.20부터 공유기가 만든 이름은 403이다. 핫스팟에서는 `http://10.42.0.1`.
- 본문의 `ok`를 본다. 거절이 HTTP 200으로 온다. 분기는 `error_code`나 상태 코드로 하고 문장으로 하지 않는다.
- token이 있는 카메라(`auth_provisioned: true`)에는 `Authorization: Bearer`를 보낸다. `<img>`에만 `?token=`을 쓴다.
- 받아도 되는 take는 `recording`, `rec_stopping`, `record_finalizing`이 모두 false일 때의 것이다.
- 브라우저 페이지에서 직접 부르면 CORS와 cross-site 검사에 걸린다. Electron main 프로세스에서 부른다.
- 핫스팟에 붙으면 PC의 인터넷이 끊긴다. 핫스팟 비밀번호는 ③에 있고 이 문서와 코드에는 적지 않는다.
- `POST /api/time`은 카메라 시계를 바꾼다. 뷰어가 부를지는 12.1의 3번과 함께 정한다.

## 부록 B. 구현 체크리스트

**TRACIN (①)**

- [ ] 모든 값은 little-endian이고 padding이 없다. offset으로 직접 읽는다.
- [ ] 색인 항목의 간격은 header의 `entryBytes`로 센다. 꼬리의 불완전한 항목은 버린다.
- [ ] `frameTimeNs`는 2⁵³을 넘는다. BigInt로 읽어 상대 시간으로 바꾼다. `first_capture_time_ns`는 JSON에서 10진 문자열이다.
- [ ] zstd는 streaming으로 풀고 길이를 `rawBytes`와 비교한다(옛 take에는 content size가 없다).
- [ ] record 길이를 검사한다: motion은 4004 B 또는 48 B, points는 `32 + 7 × count`, overlay는 구조의 합과 정확히 같다.
- [ ] `motion_floats = 0`은 "자세 없음"이고 빠짐이 아니다.
- [ ] 6D → 행렬은 ①5.3의 순서(`[x.x, y.x, x.y, y.y, x.z, y.z]`)를 따른다.
- [ ] bone 0(Entity)은 그리지 않는다. 뼈 선은 b = 2..54만.
- [ ] 손 추정이 없으면 손가락 회전이 항등이다. flags bit 4–7로 구별해 흐리게 그린다.
- [ ] 발 접촉은 [0, 1]로 자른다.
- [ ] 선속도와 각속도 field는 쓰지 않는다.
- [ ] `floor_T`가 null이면 단위 행렬로 채우지 않는다. 투영과 센서 표시를 끈다.
- [ ] `floor_aligned: false`면 y = 0이 바닥이 아닐 수 있다. 경고한다.
- [ ] points의 `frame`이 0이면 world로 쓰지 않는다.
- [ ] overlay의 `coord_space`가 0이 아니면 그리지 않는다.
- [ ] `videoFrame`이 0xFFFFFFFF이거나 sample 수 이상이면 영상이 없는 것이다.
- [ ] 같은 key의 record가 둘이면 첫 것을 쓴다.
- [ ] `stop_reason` 같은 값이 모르는 것이어도 그대로 보인다.
- [ ] fragmented MP4: timescale은 `mdhd`에서, `trun`이 여럿이면 이어서 센다.

**EGO (②)**

- [ ] 폴더 이름의 시각은 카메라 지역 시각이다. 기준 시각으로 쓰지 않는다.
- [ ] clock source가 `ntp`나 `client`가 아니면 시각을 믿지 않는다.
- [ ] 30 fps 고정으로 가정하지 않는다.
- [ ] cam0 = 오른쪽 눈 = 프레임의 앞 절반(샘플로 확인).
- [ ] 띠는 화면에서 잘라 낸다.
- [ ] calibration의 출처(stamped, backfill, missing)를 보인다. missing이면 거리 계산 기능을 끈다.
- [ ] `camera_to_imu`의 `per_unit_measured: false`는 추정값이다.
- [ ] `activity`의 `checks: 0`은 "재지 않음"이고 "가만히 있음"이 아니다.
- [ ] `video.mp4`(synthesize)만 있는 take와 segment만 있는 take를 모두 연다.
- [ ] `capture.egoc`만 있는 take는 재생할 수 없다고 안내한다.

## 부록 C. 개발 PC 메모 (2026-11-30)

- 작업 폴더는 비어 있고 git 저장소가 아니다. git 2.56은 설치돼 있다.
- Node.js, pnpm, ffmpeg가 없다. `python`은 Microsoft Store로 넘기는 연결 파일이고 실제 Python은 없다. winget은 있다.
- GPU는 NVIDIA GeForce RTX 5090 Laptop과 Intel 내장, 메모리 64 GB, HEVC 비디오 확장이 설치돼 있다. 두 영상을 함께 푸는 데 여유가 있다. 낮은 사양에서의 성능은 따로 재야 한다(8.5).
