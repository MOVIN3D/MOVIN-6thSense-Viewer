# 정렬·트림된 TRACIN + EGO 데이터 명세 (movin.alignment/1)

MOVIN × 6thSense Viewer의 **Export**가 만드는 데이터의 형식이다. 같은 장면을 동시에 녹화한 TRACIN-R1 take와 6thSense EYE2 Pro(EGO) take 한 쌍을, 시간 정렬 후 같은 구간으로 잘라 내보낸 결과다. 모델 학습의 입력으로 쓰는 것을 전제로 썼다.

- 대상 뷰어: MOVIN 6thSense Viewer 0.1.0 (2026-12-01 이후 빌드. `sync.csv`가 있는 빌드)
- TRACIN 파일 자체의 형식은 **「TRACIN-R take 데이터 형식 (format_version 1)」** 문서를 따른다. 여기서는 학습에 필요한 부분과 Export가 바꾸는 부분만 적는다.
- EGO 파일은 카메라(펌웨어 1.8.17, 계약 1.3)가 쓰는 형식 그대로다. 공식 문서가 따로 없어서, 이 문서의 EGO 설명은 실제 파일에서 확인한 내용이다.

---

## 1. 요약

| 항목 | 내용 |
|---|---|
| 한 쌍 | 폴더 두 개: `<TRACIN take 이름>_aligned/`, `<EGO take 이름>_aligned/` |
| 시간 기준 | **TRACIN이 기준축**이다. TRACIN slot `k`의 시각 = `k / 60` 초 (내보낸 take의 첫 slot이 0초) |
| 프레임 대응 | **`sync.csv`** 한 파일로 끝난다. **30 Hz 격자 표**: TRACIN slot 2개마다 한 행, 각 행에 EGO 프레임 하나 |
| TRACIN | 정확히 60 Hz slot. 자세(55 bone, motion), 라이다 점군(20 Hz = slot 3개마다), 2D overlay(20 Hz), 영상 1920×1200 HEVC 60 fps |
| EGO | 공칭 30 fps, **실제 약 30.05 fps**(4.1절). 영상 4000×1200 HEVC(IMU 띠 + 오른눈 + 왼눈을 가로로 붙인 한 장), 스테레오 보정값 |
| 구간 | 라이다 sweep 시작(sub 0)이면서 EGO 프레임이 놓인 slot에서 시작하고, **6 slot(100 ms) 단위**로 끝난다(6.3절) |
| 무손실 | 자세·점군·overlay record는 원본 바이트 그대로, 영상은 재인코딩 없이 잘라 복사 |

`sync.csv`를 위에서부터 읽으면 세 스트림이 개수 그대로 맞는다.

```
TRACIN slot   0 1 2 3 4 5 | 6 7 8 9 10 11 | …     카메라·자세: 매 slot
라이다        b x x b x x | b x x b x  x  | …     점군·overlay: slot 3개마다
sync.csv 행   0   1   2   | 3   4    5    | …     EGO 프레임: 행마다 하나 (= slot 2개마다)
```

학습 데이터로 쓸 때의 기본 흐름:

```
for row in sync.csv:                      # 한 행 = TRACIN slot 2개 (row.slot, row.slot + 1) = EGO 프레임 하나
    ego_image  = EGO 폴더 video_live_{row.segment:04d}.mp4 의 디코딩 순서 row.frame_in_segment 번째 프레임
    pose       = TRACIN 폴더 slot row.slot 의 motion (row.has_pose == 1 일 때만)
    tracin_img = TRACIN video.mp4 의 디코딩 순서 row.tracin_video_frame 번째 프레임 (비어 있으면 없음)
    points     = slot row.slot 이 속한 라이다 sweep 의 점군 (행 3개 = sweep 2개)
    |row.dt_ms| = EGO 프레임과 slot 의 시간 차이, 반 EGO 프레임(약 16.6 ms) 이내
```

**EGO 영상을 처음부터 디코딩하며 "n번째 프레임 = n번째 행"으로 세면 안 된다.** EGO가 30 fps보다 조금 빨라서 약 20초마다 프레임 하나가 표에서 빠진다(3장). 반드시 표의 `segment`, `frame_in_segment`로 프레임을 고른다.

---

## 2. 폴더 구성

Export 대상 폴더 아래에 두 폴더가 생긴다.

```
<내보낸 위치>/
├─ take_20261201-142750_aligned/          TRACIN
│   ├─ take.json
│   ├─ slots.idx
│   ├─ chunks.idx
│   ├─ motion.bin.zst
│   ├─ motion_offline.bin.zst             (오프라인 모션이 있을 때, 7.5절)
│   ├─ points.bin.zst                     (원본에 있을 때)
│   ├─ overlay.bin.zst                    (원본에 있을 때)
│   ├─ video.mp4                          (원본에 있을 때)
│   └─ sync.csv
└─ ego_20260930_181915_1690CC_aligned/     EGO
    ├─ video_live_0000.mp4 …              (0000부터 다시 번호)
    ├─ frame_map.csv
    ├─ metadata.json
    ├─ calibration.json
    ├─ encode_gaps.json                   (원본에 있을 때)
    ├─ diagnostics.json, take_context.json, card_verify.json   (원본에 있을 때, 그대로 복사)
    └─ sync.csv                           (TRACIN 폴더의 것과 바이트까지 같다)
```

- **이름**: 원본 폴더 이름 + `_aligned`. 이미 내보낸 쌍을 다시 내보내도 `_aligned`는 하나만 붙는다.
  (2026-12-01 오후 이전 빌드는 `_aligned_aligned`처럼 겹쳐 붙었다.)
- **짝 찾기**: 두 폴더의 `movin_alignment.pair` 값이 같으면 한 쌍이다(5장). 폴더 이름의 시각은 각 장비의 시계라 서로 다를 수 있으므로 짝 판단에 쓰지 않는다.
- 두 폴더는 각각 그 장비의 원래 형식이므로, 뷰어로 다시 열면 정렬된 상태로 열린다.
- 모르는 파일은 무시하면 된다.

---

## 3. sync.csv — 30 Hz 격자 대응표

TRACIN slot 2개마다 한 행. 행 `k`는 slot `2k`(그리고 `2k+1`)에 해당하고, 그 slot 시각에 가장 가까운 EGO 프레임을 담는다. 행 수 = slot 수 / 2. 첫 줄은 헤더, 구분자는 `,`, 줄 끝은 `\n`, 인코딩은 ASCII.

| 열 | 형식 | 뜻 |
|---|---|---|
| `row` | 정수, 0부터 | 행 번호 `k` |
| `slot` | 정수 | `2k`. 이 행의 TRACIN slot(다음 slot `2k+1`도 이 행에 속한다) |
| `ego_frame` | 정수, 0부터 | EGO take 프레임 번호 = `frame_map.csv`의 행 순서(헤더 제외 0부터) |
| `segment` | 정수 | EGO 영상 파일 번호. 파일 이름 `video_live_{segment:04d}.mp4` |
| `frame_in_segment` | 정수, 0부터 | 그 파일을 **처음부터 디코딩했을 때의 프레임 순번**(디코딩 순서 = 표시 순서, B-frame 없음) |
| `capture_seq` | 정수 | EGO 카메라의 캡처 순번. 4.3절 주의 참고 |
| `ego_t_s` | 실수, 소수 6자리 | 이 EGO 프레임의 시각, **TRACIN 시간축**(초). slot `s`는 `s/60` 초 |
| `dt_ms` | 실수, 소수 3자리 | `(ego_t_s − slot/60) × 1000`. EGO 프레임이 slot보다 늦으면 + |
| `has_pose` | 0 또는 1 | slot `2k`에 자세(motion record, `motion_floats = 989`)가 있으면 1 |
| `tracin_video_frame` | 정수 또는 빈칸 | slot `2k`의 TRACIN 영상 프레임. `video.mp4`를 처음부터 디코딩했을 때의 순번. 영상이 없으면 빈칸 |

예 (T1 묶음, 첫 행과 끝 행):

```
row,slot,ego_frame,segment,frame_in_segment,capture_seq,ego_t_s,dt_ms,has_pose,tracin_video_frame
0,0,0,0,5,1687,0.004768,4.768,1,3
1,2,1,0,6,1688,0.038047,4.713,1,5
2,4,2,0,7,1689,0.071325,4.659,1,7
…
782,1564,783,1,667,2470,26.061953,-4.713,1,1567
```

**EGO 프레임이 표에서 빠지는 곳** (같은 T1 묶음, 13초 근처):

```
row,slot,ego_frame,…,ego_t_s,dt_ms,…
390,780,390,…,12.983443,-16.557,…
391,782,391,…,13.016721,-16.612,…
392,784,393,…,13.083279,16.612,…      ← EGO 프레임 392는 어느 행에도 쓰이지 않는다
393,786,394,…,13.116557,16.557,…
```

알아 둘 점:

- **왜 빠지나.** TRACIN은 정확히 60 Hz지만 EGO 센서는 "30 fps 모드"에서 실제로 약 30.05 fps로 찍는다(카메라 자신의 `metadata.json`의 `capture_fps`, `live_encode.segments[].fps`가 그 값이다). EGO 프레임은 행마다 약 0.05 ms씩 slot보다 일찍 오고, 그 차이가 반 프레임(약 16.6 ms)이 되면 다음 EGO 프레임이 그 행에 더 가까워진다. 그때 EGO 프레임 하나가 표에서 빠진다. 정렬한 곳에서 약 10초 뒤에 처음, 그다음 약 20초마다 한 번이다. 빠진 프레임도 영상 파일에는 그대로 있다.
- **`dt_ms`는 쌓이지 않는다.** 항상 반 EGO 프레임(약 ±16.6 ms) 안이다. 위 예처럼 프레임이 빠지는 곳에서 −16.6 → +16.6으로 넘어간다.
- **같은 EGO 프레임이 두 행에 나오면** 카메라가 프레임을 놓친 곳이다(`capture_seq` 구멍). 그 행의 EGO 화면은 앞 행과 같다.
- **EGO 쪽에서 볼 때**: 표의 `ego_frame`은 0부터 시작해 행마다 1씩(빠진 곳에서는 2) 늘고, 마지막 행은 내보낸 EGO의 마지막 프레임이다.
- **slot `2k+1`이 필요하면**(60 Hz 자세 등) 행 `k`의 EGO 프레임을 그대로 쓰거나, `ego_t_s`로 직접 비교한다.
- 이 표는 뷰어가 정렬에 쓴 시간 모델(6.2절)의 결과를 그대로 적은 것이다. 받는 쪽이 시간 모델을 다시 구현할 필요는 없다.

---

## 4. EGO 폴더

### 4.1 영상 `video_live_NNNN.mp4`

| 항목 | 값 |
|---|---|
| 코덱 | HEVC(H.265) Main, `hvc1`, B-frame 없음 |
| 크기 | 4000 × 1200, keyframe 30프레임마다 |
| 프레임 속도 | **공칭 30 fps, 실제 약 30.05 fps.** 카메라 설정 이름은 `GST MJPEG 4000x1200@30`이지만 센서는 자기 클럭으로 약 33.28 ms마다 찍는다. 같은 take의 센서 노출 시계와 호스트 시계는 67 ppm 안에서 일치하므로 시계 오차가 아니다. 외부 트리거·고정 30.000 fps 설정은 카메라 API에 없다. MP4 타임스탬프는 공칭값 30.000 fps로 쓰여 있으니 시각으로 쓰지 않는다 |
| 색 | full range(`metadata.json`의 `live_encode.segments[].range.coded = "full"`). 디코더가 limited range로 해석하면 화면이 물빠진 색이 된다 |
| 컨테이너 | Export한 파일은 일반(non-fragmented) MP4, edit list 없음 |

**한 장의 가로 배치** (`calibration.json`의 `eye_crop_x`가 정답이다. 아래는 확인한 장비의 값):

| x 범위 (px) | 내용 |
|---|---|
| `[0, 160)` | IMU·센서 시각 바코드 띠. 300 Hz IMU 값과 노출 시각이 프레임마다 들어 있다(카메라 쪽 도구 `tools/imu_from_video.py`로 복원) |
| `cam0`: `[160, 2080)` | **오른눈**(`calibration.json`의 `cam0.position = "right"`), 1920 × 1200 |
| `cam1`: `[2080, 4000)` | **왼눈**(`cam1.position = "left"`), 1920 × 1200 |

**잘라낸 앞부분**: 재인코딩 없이 자르므로 각 take의 첫 파일은 keyframe에서 시작한다. 그래서 `video_live_0000.mp4`의 앞쪽 최대 29프레임은 take에 속하지 않는다(3장 예에서는 `frame_in_segment` 0–4). **take에 속하는 프레임은 `frame_map.csv`에 적힌 것뿐이다.** 마지막 파일은 take의 마지막 프레임에서 끝난다.

### 4.2 `frame_map.csv`

`segment,frame_in_segment,capture_seq,host_recv_us`. take 프레임마다 한 행, take 순서대로.

- `segment`, `frame_in_segment`: 3장과 같다.
- `capture_seq`: 카메라가 받은 프레임의 1부터 세는 순번. 구멍은 카메라가 놓친 프레임이다.
- `host_recv_us`: 카메라 호스트가 프레임을 받은 벽시계 시각(epoch µs). 수신 시각이라 수십 ms 흔들린다. 노출 시각이 아니다.

### 4.3 주의: 원본 `frame_map.csv`가 불완전한 경우

카메라의 `frame_map.csv`가 영상 프레임 일부만 적고 있을 수 있다(예: 마지막 segment의 행이 없음). 그래도 뷰어는 적힌 행을 그대로 쓴다.

| 프레임 | Export한 `frame_map.csv`의 값 |
|---|---|
| 카메라가 적은 프레임 | 카메라의 `capture_seq`, `host_recv_us` **그대로** |
| 적히지 않은 프레임 | **추정값.** `capture_seq`는 가장 가까운 적힌 프레임에서 프레임 수만큼 이어서 센다(그 사이에 놓친 프레임은 없다고 가정). `host_recv_us`는 적힌 프레임들에 맞춘 직선(실제 프레임 속도, epoch µs)에서 계산한다 |

- 추정한 행은 EGO `metadata.json`의 `movin_alignment.egoFrameMapEstimated`에 `[[첫 행, 끝 행], …]`(내보낸 `frame_map.csv`의 0부터 센 행 번호, 끝 포함)으로 적힌다. 이 키가 없으면 모든 행이 카메라 값이다.
- 추정한 구간도 시각은 실제 프레임 속도(약 30.05 fps)를 따른다. 그래서 `sync.csv`는 이 구간에서도 정상으로 동작한다. 다만 이 구간에서 카메라가 프레임을 놓쳤다면 그 구멍은 알 수 없다.
- 뷰어의 Alerts에는 `frame_map.csv lists N of M video frames …`(원본) 또는 `N rows of frame_map.csv were estimated …`(편집본)로 표시된다.

> 2026-12-01 오후 이전 빌드는 이 경우 적힌 행까지 버리고 모든 값을 다시 만들었다(`capture_seq`를 1부터, `host_recv_us`를 epoch가 아닌 take 첫 프레임부터의 µs로, 시각은 공칭 30.000 fps). `host_recv_us`가 10¹⁵보다 작으면 그 빌드의 결과물이니 원본에서 다시 내보낸다.

> 확인된 사례: 샘플 `ego_20260930_181915_1690CC`는 영상 2592프레임(파일 3개)인데 `frame_map.csv`에는 segment 0·1의 1802행만 있다. 그런데 `encode_gaps.json`은 `frame_map_rows: 2592`라고 적고 있다. 카메라 쪽 확인이 필요하다. **T1 묶음이 이 경우다**: 784행 중 앞 116행(원본 프레임 1686–1801)이 카메라 값이고, 뒤 668행이 추정값이다(`egoFrameMapEstimated: [[116, 783]]`). 추정 구간의 시각도 카메라가 적은 행에서 잰 실제 속도 30.049 fps를 따른다.

### 4.4 `calibration.json` (스테레오 보정)

`schema: "opencv-stereo"`, `distortion_model: "kannala_brandt"`(OpenCV `cv2.fisheye` 모델). 원본 그대로 복사된다.

| 키 | 뜻 |
|---|---|
| `image_size` | `[1920, 1200]`. 한쪽 눈 이미지 크기. 좌표는 **잘라낸 눈 이미지 기준**(전체 4000 px 프레임에서 `eye_crop_x`의 시작값을 뺀 x) |
| `eye_crop_x.cam0`, `.cam1` | 전체 프레임에서 각 눈의 x 범위 `[시작, 끝)` |
| `cam0.K`, `cam1.K` | 3×3 내부 행렬 |
| `cam0.dist`, `cam1.dist` | fisheye 왜곡 `[k1, k2, k3, k4]` |
| `cam0.position`, `cam1.position` | `"right"` / `"left"` |
| `stereo.R`, `stereo.T` | 두 카메라 사이 외부 파라미터(m). 값으로 보아 OpenCV `stereoCalibrate` 규약 **`X_cam1 = R · X_cam0 + T`**(T ≈ (+0.059, 0, 0) m, 기준선 59 mm)로 보인다. 장비 쪽 문서로 확인이 필요하다 |
| `stereo.baseline_m` | 기준선 길이 |
| 그 밖 (`coverage`, `binding`, `rms_px` …) | 보정 품질·출처 정보 |

### 4.5 `metadata.json`, `encode_gaps.json`

카메라가 쓴 문서를 그대로 복사하고 아래 값만 내보낸 take에 맞게 바꾼다.

- `metadata.json`: `frame_count`, `received_frames`, `written_frames` = 내보낸 프레임 수. `duration_s`, `capture_span_s` = 내보낸 구간 길이. `live_encode.segments` = 새 파일 목록과 각 파일의 프레임 수(앞쪽 take 밖 프레임 포함). `live_encode.frame_map_rows`. 그리고 `movin_alignment`(5장).
- `encode_gaps.json`: `frames_offered`, `frames_encoded`, `frame_map_rows` = 내보낸 프레임 수. `segments` = 새 파일 목록.
- 그 밖의 키(`start_time`, `clock_anchors`, `sensor_clock`, `card`, `self_test` …)는 **원본 take 전체에 대한 값**이다. 잘라낸 구간과 맞지 않을 수 있다.
- `start_time`: 원본 녹화 시작 시각이다. 내보낸 첫 프레임의 시각이 아니다.

---

## 5. 정렬 정보 `movin_alignment`

TRACIN `take.json`과 EGO `metadata.json`에 같은 객체가 들어간다(`partner`만 다르다).

```json
"movin_alignment": {
  "schema": "movin.alignment/1",
  "pair": "take_20261201-142750|ego_20260930_181915_1690CC|3543|1686",
  "partner": "take_20261201-142750_aligned",
  "offsetSec": 0.004768,
  "source": {
    "tracin": "take_20261201-142750",
    "ego": "ego_20260930_181915_1690CC",
    "tracinSlots": [3543, 5108],
    "egoFrames": [1686, 2469]
  },
  "exportedAt": "…",
  "egoFrameMapEstimated": [[116, 783]]
}
```

(T1 묶음 EGO `metadata.json`의 값. `egoFrameMapEstimated`는 4.3절.)

| 키 | 뜻 |
|---|---|
| `pair` | 한 쌍의 식별자. 두 폴더에서 같다 |
| `partner` | 짝 폴더의 이름 |
| `offsetSec` | 내보낸 EGO 첫 프레임의 TRACIN 시각(초) = `sync.csv` 첫 행의 `ego_t_s`. 6.3절 규칙 때문에 반 slot(8.3 ms) 이내다 |
| `egoFrameMapEstimated` | (EGO 쪽에만, 있을 때만) 추정값으로 채운 `frame_map.csv` 행 범위. 4.3절 |
| `source.tracin`, `source.ego` | 잘라낸 원본 take의 폴더 이름. 이미 내보낸 쌍을 다시 내보냈으면 그 쌍의 이름이다 |
| `source.tracinSlots` | 원본 TRACIN take에서 잘라낸 slot 범위 `[첫, 끝]`(끝 포함) |
| `source.egoFrames` | 원본 EGO take에서 잘라낸 프레임 범위 `[첫, 끝]`(끝 포함, frame_map 순서 번호) |
| `exportedAt` | 내보낸 시각(UTC) |

---

## 6. 시간과 정렬의 정확도

### 6.1 정렬 방법

사람이 뷰어에서 두 영상을 보며 EGO를 프레임 단위로 밀어 같은 순간을 맞춘다. 그래서 정렬은 **두 장비의 시계가 아니라 영상 내용**에 근거한다.

- 어떻게 밀든(버튼, 타임라인 끌기) 맞춘 위치에서 EGO 프레임이 TRACIN slot 시각에 정확히 놓이도록 offset이 slot 격자(1/60 s)에 붙는다. 그래서 맞춘 곳의 `dt_ms`는 0이다.
- 정렬 오차는 맞춘 사람의 판단에 달려 있다. 보통 EGO 1프레임(≈33 ms) 이내다.
- EGO의 실제 속도(약 30.05 fps)는 EGO 프레임 시각(6.2절)에 들어 있다. 그래서 정렬한 곳에서 멀어져도 시각이 어긋나지 않는다(4.3절의 경우는 예외).

### 6.2 EGO 프레임 시각 (뷰어의 시간 모델)

`sync.csv`의 `ego_t_s`는 다음으로 계산된다. 참고용이며 다시 구현할 필요는 없다.

1. 원본 `frame_map.csv`가 완전하면: `(capture_seq, host_recv_us)`에 60초 구간마다 직선을 맞춘다. 수신 시각의 흔들림을 없애고, 실제 프레임 속도(약 30.05 fps)를 담는다. 놓친 프레임은 `capture_seq` 구멍만큼 시간이 벌어진다.
2. 불완전하면: MP4 sample 시각(파일들을 이어 붙임, 공칭 30.000 fps). 4.3절 참고.
3. TRACIN 시각 = `EGO 시각 + offset`. 그다음 내보낸 첫 slot을 0초로 옮긴다.

### 6.3 잘라내는 범위

목표는 세 스트림이 한꺼번에 시작하고 한꺼번에 끝나는 것이다. 카메라는 매 slot, 라이다는 slot 3개마다, EGO는 slot 2개마다이므로 셋이 다시 만나는 주기는 **6 slot(100 ms)**이다.

1. EGO 프레임 중 TRACIN take 안(In/Out을 정했으면 그 안)에 드는 것과, 그 EGO 프레임들이 덮는 시간의 slot을 고른다. 프레임 하나는 다음 프레임까지의 시간을 대표한다고 본다(slot `s`는 `[s/60, (s+1)/60)`, EGO 프레임 `f`는 `[t_f, t_f + EGO 간격)`). 경계는 반 slot(8.3 ms)까지 허용한다.
2. 시작을 **라이다 sweep이 시작하는 slot(sub 0)이면서 EGO 프레임이 놓인(반 slot 이내) 첫 slot**으로 옮긴다.
3. 길이를 **6 slot의 배수**로 줄인다. 마지막 slot은 sub 2(sweep의 끝)가 된다.
4. EGO는 첫 행의 프레임부터 마지막 행의 프레임까지 내보낸다(표에서 빠지는 프레임도 파일에는 들어 있다).

그래서 TRACIN slot 수 = 6의 배수, 라이다 sweep 수 = slot 수 / 3(모두 온전한 sweep), `sync.csv` 행 수 = slot 수 / 2이다. 양 끝에서 최대 5 slot(83 ms)씩 잘려 나갈 수 있다.

### 6.4 TRACIN 시각

slot `k`의 시각은 `k/60` 초로 정확하다(TRACIN 명세 3.3). 실제 촬영 시각이 필요하면 `slots.idx`의 `frameTimeNs`를 쓴다.

---

## 7. TRACIN 폴더

형식은 TRACIN 명세(format_version 1)와 같다. 학습에 주로 쓰는 부분만 요약한다. 바이트 단위 정의는 원문을 따른다.

### 7.1 Export가 바꾸는 것

| 파일 | 내보낸 결과 |
|---|---|
| `slots.idx` | 잘라낸 구간의 항목만. `videoFrame`은 새 `video.mp4` 기준 번호로 바뀐다 |
| `motion.bin.zst` | 구간 안 slot의 record만, **원본 바이트 그대로** |
| `points.bin.zst`, `overlay.bin.zst` | 구간이 걸친 sweep의 record만(20 Hz), 원본 바이트 그대로 |
| `*.bin.zst` 압축 | **압축하지 않은 zstd frame**(raw block)으로 다시 쓴다. 표준 zstd 디코더로 그대로 풀린다. content size는 있고 checksum은 없다. 그래서 파일이 원본보다 크다 |
| `chunks.idx` | 새로 쓴 frame들을 가리킨다 |
| `video.mp4` | 재인코딩 없이, 첫 slot의 영상 프레임 이전 keyframe부터 마지막 slot의 영상 프레임까지 복사한다. 일반(non-fragmented) MP4다. 앞쪽 최대 29프레임은 첫 slot보다 이르다. slot과 영상의 연결은 **오직 `slots.idx`의 `videoFrame`**(= `sync.csv`의 `tracin_video_frame`)으로 한다 |
| `take.json` | `duration_ms`, `slots`(count, first/last slot_seq, first/last sweep_id, motion_frames, image_frames), `video.frames`가 새 값이 된다. `gaps = []`가 되고 `missing`, `files` 키는 지워진다. `movin_alignment`가 추가된다 |
| `take.start.json` | 복사하지 않는다(완성 take에서는 쓰지 않는 파일) |

`take.json`의 그 밖의 키(`started_at`, `ended_at`, `counters`, `start_wall_ms` …)는 **원본 take 전체에 대한 값**이다.

### 7.2 slot과 sweep

- slot = 60 Hz 시간 칸. `slot_seq = sweep_id × 3 + sub`(sub 0..2). 내보낸 take의 slot `k` = `slots.idx`의 `k`번째 항목.
- 자세(motion)는 slot마다(60 Hz). 점군·overlay는 sweep마다(20 Hz)이고, 그 sweep의 sub 0·1·2 slot이 같은 record를 쓴다.
- 내보낸 take는 sub 0에서 시작하고 sub 2에서 끝나므로(6.3절) 모든 sweep이 온전하다. slot `s`의 sweep 번호(내보낸 take 안) = `s // 3`.

### 7.3 자세 (motion record)

`FrameInfo` 48 B + f32 × 989. `motion_floats = 0`이면 그 slot은 자세가 없다(`sync.csv`의 `has_pose = 0`).

| float 위치 | 내용 |
|---|---|
| `3b + {0,1,2}` (b = 0..54) | 위치(m). bone 0(Entity)은 world, bone 1(Hips)은 Entity 기준, bone 2..54는 부모 기준 |
| `165 + 6b + {0..5}` | 6D 회전 `[x.x, y.x, x.y, y.y, x.z, y.z]`. bone 0은 world, 나머지는 부모 기준 |
| `495…824` | 선속도·각속도: **쓰지 말 것**(단위 미확인) |
| `825, 826` | 발 접촉 [왼발, 오른발], 약 0..1 |
| `827 + 3(b−1) + {0,1,2}` (b = 1..54) | skeleton offset(부모 기준 rest offset, m). bone 1의 값은 rest offset이 아니다 |

- 6D → 회전행렬: `x = normalize(r[0], r[2], r[4])`, `z = normalize(x × (r[1], r[3], r[5]))`, `y = z × x`. 열이 x, y, z.
- world 자세(FK): bone 번호 순서대로 `R_w[b] = R_w[p]·R[b]`, `t_w[b] = R_w[p]·t[b] + t_w[p]`(p = 부모).
- Rest pose는 모든 bone의 축이 world 축과 같은 T-pose다(회전 = 항등).
- 손 추정이 없는 구간의 손가락 회전은 항등(곧게 편 손가락)이다.
- 55 bone 이름과 부모는 TRACIN 명세 5.3의 표를 따른다(`Entity, Hips, Spine, Spine1, Spine2, Spine3, Neck, Neck1, Head, RightShoulder, …, LeftToeBase`).

### 7.4 점군·overlay·영상

- 점군(`points`): world 좌표 i16 mm. `format` 2(점당 6 B, 새 take) 또는 1(점당 7 B, intensity 포함, 옛 take)이며 record마다 확인한다. `flags` bit0 `PersonFirst`이면 앞의 `person_count`개 점이 추적 대상의 점이다.
- overlay: TRACIN 영상의 왜곡 원본 pixel 좌표에 사람 윤곽, bbox, COCO 17 keypoint, 손 정보.
- 영상: HEVC 1920 × 1200, 60 fps, keyframe 30프레임마다, B-frame 없음, **full range BT.601**(옛 desktop take는 태그가 limited·BT.709로 잘못 붙어 있으니 태그를 무시하고 full range BT.601로 해석).
- 카메라 보정: `take.json`의 `calibration.camera`(OpenCV rational 모델), `calibration.extrinsic.T_cam_lidar`, `capture.floor_T`(world ← lidar).

### 7.5 오프라인 모션 `motion_offline.bin.zst`

촬영 중 계산한 모션(`motion.bin.zst`, 온라인)을 촬영 뒤에 다시 계산한 모션이다. 있을 때만 들어 있고, 뷰어는 이 파일이 있으면 3D 화면을 둘로 나눠 두 모션을 나란히 보여 줄 수 있다.

**파일을 만드는 규칙**

1. 위치와 이름: TRACIN take 폴더 안의 `motion_offline.bin.zst`. 다른 파일은 건드리지 않는다.
2. 구조: `motion.bin.zst`와 **같은 record frame을 같은 바이트 위치에** 둔다. 즉 `chunks.idx`의 motion 항목(`fileOffset`, `compressedBytes`, `rawBytes`)이 두 파일에 똑같이 맞아야 한다. record의 수, 순서, 20 B 헤더(`sweep_id`, `epoch`, `sub`, 길이)는 그대로 두고 payload 안의 값(7.3절의 float)만 바꾼다. Export가 쓴 take는 압축하지 않은 zstd frame이므로 파일을 복사해 그 자리의 값만 덮어쓰면 된다.
3. 표시: 마지막 record frame **뒤에** zstd skippable frame 하나를 붙인다.

| 바이트 | 내용 |
|---|---|
| u32 LE | `0x184D2A50` (zstd skippable frame magic) |
| u32 LE | `N` = 뒤따르는 JSON의 길이 |
| `N` B | UTF-8 JSON |

```json
{ "schema": "movin.motion_offline/1", "source": "motion.bin.zst", "model": "<모델 또는 파이프라인 이름>", "version": "<버전>", "marked_at": "2026-12-07T07:39:55Z" }
```

- `schema`는 필수이고 값은 `movin.motion_offline/1`이다. `source`, `model`, `version`, `marked_at`, `note`는 권장이며, 다른 키를 더 넣어도 된다.
- 표준 zstd 디코더는 skippable frame을 건너뛰고, `chunks.idx`는 이 frame을 가리키지 않는다. 그래서 표시가 붙은 파일도 보통의 motion 파일로 읽힌다.
- `python tools/mark_offline_motion.py <TRACIN 폴더> --model <이름> --version <버전>`이 구조를 확인하고 표시를 붙인다(`--show`는 표시를 읽기만 한다).

**읽는 쪽**

- 파일이 `chunks.idx`가 말하는 motion frame보다 짧거나 frame이 맞지 않으면 그 take의 오프라인 모션이 아니다. 뷰어는 경고를 내고 쓰지 않는다.
- 표시가 없으면 뷰어는 경고와 함께 오프라인 모션으로 보여 준다.
- Export는 `motion.bin.zst`와 같은 구간으로 잘라 함께 쓰고, 표시를 그대로 옮긴다. `sync.csv`의 `has_pose`와 `slots.idx`는 온라인 모션 기준이다.

---

## 8. 좌표계

| 대상 | 좌표계 |
|---|---|
| TRACIN 자세·점군 | world: 오른손 좌표계, x 오른쪽, y 위, z 뒤(센서 쪽), 단위 m, 바닥 y = 0 |
| world 원점 | 새 take는 센서 앞 3.5 m 바닥(`capture.floor_T`의 `T[11]` ≈ 3.5), 옛 take는 센서 바로 아래(`T[11]` ≈ 0). **Export는 좌표를 바꾸지 않는다.** 섞어 쓸 때는 옛 take의 z에 `3.5 − T[11]`을 더해 맞춘다(TRACIN 명세 7장) |
| EGO 이미지 | 각 눈의 카메라 좌표(OpenCV: x 오른쪽, y 아래, z 앞) |

**EGO 카메라와 TRACIN world 사이의 외부 파라미터는 없다.** EGO 카메라는 머리에 쓰지만 머리(Head bone)에 대한 장착 위치·자세는 보정되지 않았다. 뷰어의 3D 뷰에 보이는 EGO 카메라 위치는 Head bone과 발 방향으로 추정한 그림일 뿐이고, 데이터에 들어 있지 않다. 학습에서 EGO 카메라 자세가 필요하면 Head bone(bone 8)의 world 자세를 출발점으로 쓰고, 장착 오프셋은 따로 추정해야 한다.

---

## 9. 받는 쪽 확인 목록

- [ ] 두 폴더의 `movin_alignment.pair`가 같다.
- [ ] 두 폴더의 `sync.csv`가 같다.
- [ ] `slots.idx` 항목 수 = `take.json`의 `slots.count`이고 6의 배수다. 첫 slot은 sub 0, 마지막 slot은 sub 2다.
- [ ] `sync.csv` 행 수 = slot 수 / 2, 행 `k`의 `slot` = `2k`.
- [ ] `sync.csv`의 `ego_frame`은 0에서 시작해 1(빠진 곳은 2)씩 늘고, 마지막 값 = `frame_map.csv` 행 수 − 1 = `metadata.json`의 `frame_count` − 1.
- [ ] `|dt_ms|` ≤ 반 EGO 프레임(약 16.6 ms), 첫 행의 `dt_ms` ≈ 0.
- [ ] `has_pose`는 그 slot의 motion record에 989개 float가 있는지와 맞는다.
- [ ] EGO `metadata.json`에 `movin_alignment.egoFrameMapEstimated`가 있으면 그 행들은 추정값이다(4.3절). `host_recv_us`가 10¹⁵ 미만이면 이전 빌드의 결과물이니 다시 내보낸다.
- [ ] EGO 영상은 full range로 디코딩한다.

이 목록은 `check_export.py`(뷰어 저장소의 `tools/`, 전달 묶음에도 포함)로 한 번에 확인할 수 있다. Python 3.9 이상과 `pip install zstandard`가 필요하다.

```
python check_export.py <두 *_aligned 폴더가 든 폴더>
```

---

## 10. 변경 이력

| 날짜 | 내용 |
|---|---|
| 2026-12-07 | 오프라인 모션 `motion_offline.bin.zst`와 그 표시(7.5절) 추가 |
| 2026-12-01 | 첫 판. `sync.csv`(30 Hz 격자 대응표) 추가, `_aligned` 접미사 중복 수정, 6 slot 주기로 자르는 규칙(6.3절), 수동 정렬 offset을 slot 격자에 붙임, 불완전한 카메라 `frame_map.csv`의 값 보존과 추정 행 표시(`egoFrameMapEstimated`) |
