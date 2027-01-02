# 레슨카드 Pro 결제 서버 (초경량 서드리스)

`index.html`은 그대로 두고, **결제 승인과 이용권 코드 발급만** 처리하는 함수 하나입니다.
지금은 `index.html`의 `TOSS_LIVE_ENABLED = false`라서 **아무 일도 일어나지 않고**, 사이트 화면도 기존과 똑같습니다.
토스페이먼츠 심사가 통과하면 아래 순서대로 세 줄만 채워 결제를 엽니다.

```
serverless/
├─ confirm.js              # 본체 — Cloudflare Worker 단일 파일 (환경변수만 넣으면 끝)
├─ vercel/api/[...path].js # Vercel로 올릴 때 쓰는 15줄 어댑터 (confirm.js를 그대로 사용)
└─ README.md
```

## 하는 일

| 주소 | 하는 일 |
| --- | --- |
| `GET /health` | 배포 확인용 `{ ok: true, keyMode, aiMode }` |
| `POST /confirm` | 토스 결제 승인(`/v1/payments/confirm`) → 이용권 코드 발급 |
| `POST /license` | 다른 기기에서 이용권 코드 검증 → Pro 만료일 반환 (`lifetime:true` = 평생 VIP 코드) · IP당 10분 60회 |
| `POST /vip` | VIP 초대 코드 검증(환경변수 `VIP_CODES`) → HMAC 이용권 코드 발급(평생 `LC1V…` / 기한 `LC1M…`) · 본문 1KB · IP당 10분 10회 |
| `POST /download-link` | `{ key, licenseCode, inline? }` → 이용권 코드 검증 후 Pro 전용 파일 120초 서명 URL 발급(Supabase 비공개 버킷 `pro-files`). 기본은 첨부 내려받기(`&download=한글파일명`), `inline:true`면 새 탭에서 바로 보기(악보 크게 보기) · IP당 10분 120회 |
| `POST /reply` | 학부모 카톡 AI 맞춤 답장(OpenAI `gpt-4o-mini`) → `{ ok, reply, mode: 'ai' }` · 메모는 저장하지 않음 |
| `POST /batch-report` | 원생별 피드백 일괄 생성(OpenAI `gpt-4o-mini`) → `{ ok, items:[{id,text}], mode: 'ai' }` · 목적 6가지(`today`·`weekly`·`monthly`·`vacation`·`consult`·`concours`) · 원생 1~10명씩, 이름은 `[학생N]` 토큰만 받음 · 메모는 저장하지 않음 |

### `POST /reply` — 학부모 카톡 AI 맞춤 답장

- 입력: `{ situation, direction, tone, memo, hasName, auto, honorific, licenseCode }`
  - `memo` 최대 500자. **학생 이름은 프론트엔드(counsel.html)가 기기 안에서 `[학생]`으로 마스킹한 뒤에만 보내고, 이름 입력칸 값 자체를 보내지 않는다**(`hasName` 불리언만).
  - `honorific`(선택): `mother`(어머님) · `father`(아버님) · `parent`(학부모님, 값이 없을 때 기본) · `self`(본인(성인) 수강생 — `어머님`·`학부모님` 같은 표현 금지, `회원님`·`[학생]님`). `counsel.html`의 받는 분 호칭 칩(`lessoncard.honorific.v1`)을 그대로 보낸다.
  - `auto: true`면 사용자가 대응 방향을 직접 고르지 않고 메시지에서 자동으로 추정해 넘긴 요청이다. 서버는 `absence`+`refuse`를 `check`(일정 확인)로 내리고, 프롬프트에 “확정되지 않은 자동 추정 방향”으로 표시한다.
  - `situation`에 `notice`(일정·안내 요청: 시간 변경·입금 확인·하원 픽업·참가 취소)가 있다. 방향은 `check`(확인 후 안내) · `ask`(가능한 시간 여쭤보기) · `safe`(픽업·안전 확인). 프론트 `rhInfer`가 시간·요일 변경, 입금·납부 확인, 대리 픽업, 콩쿠르·발표회 참가 취소를 `notice`/`check`로 우선 분류해 진도 비교로 새지 않게 한다.
  - 메시지 의도(`replyIntents`: 시간 변경·입금 확인·픽업·참가 취소·환불)를 읽어 시스템 프롬프트에 전용 규칙을 넣는다. 일정을 임의로 확정(`조정하겠습니다`·`그때 뵙겠습니다`)하거나 미납·참가비·환불을 사실처럼 단정하면 `replyViolation` 가드가 막고, “다시 쓰기 안내”를 붙여 최대 2회까지 다시 받는다. 두 번 다 걸리면 502 `AI_UNSAFE`로 프론트가 기본 문장으로 폴백한다.
  - 본문 4KB 제한, IP당 10분에 20회(유효한 이용권 코드가 있으면 60회) 요청 제한.
- 환경변수 `OPENAI_API_KEY`(선택): **없으면** `503 { ok:false, code:'NO_AI_KEY', message:'AI 키 미설정' }`을 돌려주고, "
  프론트엔드가 기존 72개 템플릿으로 자동 폴백한다. 키 값은 절대 프론트엔드·깃에 넣지 않는다.
  - (선택) `OPENAI_MODEL` — 기본값 `gpt-4o-mini`.
- AI 호출이 실패(`AI_FAILED`·`AI_TIMEOUT`·`AI_UNREACHABLE`·`AI_EMPTY`)해도 프론트엔드가 템플릿으로 폴백하므로
  서버 오류는 502/504와 코드로만 알린다(내부 사유는 서버 로그에만).
- `AI_UNSAFE`: 프롬프트를 무시하고 메시지에 없는 사유(`가족 행사`·`시험`·`여행`·`병결` 등)나 “원칙상 보강이 불가능하다” 같은 학원 규정 단정, 선택한 호칭과 다른 호칭(예: `본인(성인)`인데 `어머님`·`학부모님`), 또는 시간 변경 확정(`SCHEDULE_CONFIRM`)·미납 단정(`PAYMENT_CLAIM_DENIED`)·픽업 오독(`PICKUP_MISREAD`)·참가비 날조(`EVENT_FEE_FABRICATED`)·환불 약속(`REFUND_PROMISED`)이 응답에 남으면 그 응답을 버리고 502로 돌려보낸다(프론트는 안전한 기본 문장으로 폴백).
- 2026-12-29 — 새 카톡이 분명히 시간 변경·입금 확인·픽업·참가 취소 문의인데 클라이언트가 이전 상담의 상황(수강료·미납 등)을 보내와도 서버가 `notice`/`check`로 바로잡고, 응답에 요청과 무관한 미납·수강료·진도·곡 완성도·연습·숙제·교재 이야기가 끼면 `OFFTOPIC` 재시도로 막는다(메시지에 실제로 적힌 말이면 허용).
- 2027-01-02 — 원문에도, 사용자가 고른 상황·방향(`practice` 또는 `compare`+`practice`)에도 연습 이야기가 없는데 AI가 "연습이 부족하다"·"연습을 더 꾸준히 해 달라"처럼 연습을 원인·요구로 넘겨짚으면 `INVENTED_CAUSE:연습`으로 재시도한다(`REPLY_PRACTICE_CLAIM_RES`). 특히 진도 비교(`compare`, `auto` 또는 `pace`) 답장에는 원문에 연습·숙제 언급이 없으면 "연습"이라는 단어 자체를 쓰지 않게 막는다. 진도 비교 프롬프트에는 "연습 부족 단정 금지"와 함께 다음 교재 기준(양손 박자 유지·악보를 스스로 읽는 독보력 등)을 짚고 "다음 수업 때 확인한 뒤 말씀드리겠다"로 마무리하라는 지시를 넣는다. 프론트 `counsel.html`의 예시 카드도 같은 분류 함수(`rhInfer`)를 쓰고, 로컬 폴백 템플릿(`RH_T.compare.pace`)은 연습을 언급하지 않는다.
- `GET /health`의 `aiMode`는 `on`/`off`로 키 설정 여부만 보여준다(키 원문은 내보내지 않음).

### `POST /batch-report` — 원생별 피드백 일괄 생성

- 입력: `{ tone, purpose, students: [{ id, notes }], licenseCode, honorific }`
  - `tone`: `warm`(따뜻하게) · `pro`(전문적으로) · `key`(핵심만)
  - `purpose`(선택, 2027-01-02): `today`(오늘 수업 피드백, 값이 없을 때 기본) · `weekly`(주간 피드백) · `monthly`(월간 피드백) · `vacation`(방학 전 평가) · `consult`(학부모 상담용 평가) · `concours`(콩쿠르 준비 상황 안내). 화이트리스트에 없는 값은 `400 INVALID_INPUT`. 목적은 시스템·사용자 프롬프트의 `[목적]`과 마지막 지시문에 반영되고, 목적에 맞지 않는 기간·행사 표현을 지어내지 않도록 규칙 1-15로 막는다.
  - `honorific`(선택): `mother`(어머님, 기본) · `father`(아버님) · `parent`(학부모님) · `self`(성인 본인·`[학생N]님`). `index.html`의 학생 호칭 설정(`lessoncard.honorific.v1`)을 `batch-report.html`이 그대로 보낸다.
  - 한 요청에 최대 10명(`id` 1~99, `notes` 300자까지). `batch-report.html`이 30명을 8명씩 나눠 보낸다.
  - **원생 이름은 프론트엔드가 기기 안에서 `[학생1]`·`[학생2]` 토큰으로 가린 뒤에만 보내고, 이름 필드 자체를 보내지 않는다.**
  - 본문 24KB 제한, IP당 10분에 12회(유효한 이용권 코드가 있으면 40회) — OpenAI 호출 시도(첫 시도 + 가드 재시도 각각)마다 1회로 센다.
  - **무료(유효한 이용권 코드 없음)는 한 번에 3명까지** — `students.length > 3`이면 `403 { ok:false, code:'PRO_REQUIRED' }`. 프론트 UI와 별개로 서버가 강제한다.
- 응답: `{ ok:true, items:[{ id, text }], mode:'ai', honorific, purpose }` — 요청된 원생별 피드백 문구.
- 항상 **선생님이 학부모님께 보내는 문장**이다. 학생 본인이 되어 "안녕하세요, [학생1]입니다"처럼 자기소개하거나 "안녕하세요, [학생1]!"·"[학생1]아"처럼 학생에게 직접 말하는 문장은 서버 후처리(`repairBatchHonorific`)로 `[학생N] 어머님(아버님/학부모님/님), 안녕하세요.` 형태로 교정하고, 규칙 위반이 남으면 최대 4회까지 다시 쓴다.
- 메모의 숫자·마디 수·손가락 번호(예: `4마디→16마디`, `3·4번`, `3주째`)는 모든 톤에서 그대로 포함하고, "모름"이라고 적힌 항목을 전제로 조언하지 않으며, 문제점을 반대 의미(예: 묻힘→돋보임)로 뒤집거나 메모에 없는 원인(긴장·연습 부족·컨디션 등)을 추측하지 않는다 — 서버 가드(`batchViolations`)가 이를 확인하고 위반 시 다시 요청한다.
- 추가 가드: 원문에 미래 약속 표현이 없는데 "앞으로 1회 더"·"1회 더 수업"·"추가로 2회" 같은 향후 횟수 약속을 지어내거나(`FUTURE_COUNT`), 교사용 메모("이전 수업과 비교 불가" 등)를 본문에 옮기거나 비교·성장 과장("이전보다", "늘었다·발전했다·향상됐다")을 쓰면(`META_NOTE_LEAK`·`META_EXAGGERATE`) 차단·재시도한다. 학부모 호칭일 때 학생에게 "-시-" 높임("빠르셔서", "잘 하셔서")을 쓰거나(`STUDENT_HONORIFIC`, 호칭 `self`일 때는 허용), 원문에 없는 숫자("16마디"만 있는데 "4마디씩")를 만들거나(`INVENTED_NUMBER`), "꾸준한 지도 부탁드립니다"처럼 지도를 학부모에게 떠넘기는 표현(`OFFLOAD_TEACHING`)이 남아도 재시도한다.
- `batch-report.html`의 폴백 템플릿도 메모에 "비교 불가"·"첫 수업 1회" 조건이 있으면 교사용 메모를 인용하지 않고, 과장·잘림·미래 횟수 왜곡 없는 전용 담백 문장으로 채운다(메모 조각은 마침표에서도 나눠 인용).
- 음악적 의미·방향 보존 가드(2026-12-28): "왼발은 쉬고 오른발로만 페달 연습"을 "왼발도 함께 연습"으로 뒤집거나(`REVERSED_PEDAL_FOOT`), "손가락 번호를 자주 바꿔 침" 같은 실수를 "바꾸는 연습"으로 돌리거나(`MISTAKE_AS_PRACTICE`), "빠르게 치면 왼손이 먼저 나옴"을 "어려움이 없어요" 같은 반대 의미로 쓰면(`REVERSED_PROBLEM`) 규칙 위반으로 재시도한다.
- 2026-12-29 — 메모에 없는 다음 주·앞으로의 연습량 증가 약속·계획("하루 5분으로 줄였다"만 있는데 "다음 주에는 하루 10분으로 늘려 보세요")을 지어내면 `PRACTICE_PROMISE`로 재시도한다. 프론트의 이름 마스킹은 그 원생 본인 이름만 가리고, 음악 용어(`선율`·`리듬`·`박자` 등)와 같은 이름 조각은 가리지 않는다(명단의 `선율`이 다른 학생 메모의 `선율이 들림`을 가로채지 않게).
- `OPENAI_API_KEY`가 없거나 AI 호출이 실패해도 프론트엔드가 자체 폴백 문장(원생마다 문장 구조가 다른 템플릿 · 호칭 설정 반영)으로 채운다.
- 2027-01-02 — **숙제 vs 완료 구분**: 메모에 `~하기`·`~연습하기`·`~해 오기`·`~준비하기`·`숙제`·`과제`·`다음 수업까지` 같은 앞으로 할 일이 있으면 과거형(`연습했어요`·`해 왔어요`·`완료했어요`)으로 쓰지 않고 앞으로 할 숙제로만 쓰도록 시스템 프롬프트 규칙 1-16과 가드 `HOMEWORK_PAST`(메모에 이미 한 일이 함께 있으면 허용)를 추가했다. `아직 ~ 전`·`아직 부족` 같은 현재 상태 메모에 없는 기한·일정 계획(`다음 수업까지 ~하겠습니다`)을 지어내면 규칙 1-17·가드 `INVENTED_PLAN`으로 재시도한다. **목적 6종 차별화**: `BATCH_PURPOSES`에 `structure`·`vocab`·`closing`을 두고 시스템 프롬프트의 `[목적 구조]`·`[목적 어휘]`·`[목적 맺음말]`과 사용자 프롬프트 힌트(숙제 표현·현재 상태 메모)로 목적별 구조·어휘·맺음말을 가른다. 후처리 `repairBatchHonorific`는 `○○ 어머님, 안녕하세요. 어머님.`처럼 같은 인사에서 호칭이 두 번 겹친 문장을 정리한다(규칙 1-18).

- **결제 금액은 이 파일의 `PRICES`가 기준**입니다. 브라우저에서 금액을 조작해도 표와 다르면 승인하지 않습니다.
  (`monthly` 4,900원 / `yearly` 49,000원 — `index.html`의 `data-toss-amount`와 같아야 합니다.)
- 승인된 결제(`status: DONE`, `totalAmount` 일치, `orderId` 일치)일 때만 코드를 줍니다.
- 새로고침·중복 클릭으로 같은 결제를 다시 승인하면 토스가 `ALREADY_PROCESSED_PAYMENT`를 주는데, 이때는 결제를 조회해 **같은 이용권 코드**를 다시 발급합니다.
- 이용권 코드는 서버 비밀키로 서명한 값이라 위조·만료일 변조가 안 됩니다(저장소·DB 없이 동작).

## 이용권 코드 형식

```
LC1M-2FPCV-7B-NCF8DQMR   ← 예시 (발급할 때마다 달라짐)
 │  │      │  └ 서명 8자리 (HMAC, 서버 비밀키)
 │  │      └ 주문 해시 4자리
 │  └ 만료일 3자리 (2020-01-01부터 일수, Base32)
 └ 이용권 M(1개월·기한) / Y(1년) / V(VIP 평생 · 만료일 자리 32767 = 2109-09-18)
```

## 환경변수 (2026-12-28 추가)

| 이름 | 설명 |
| --- | --- |
| `VIP_CODES` | 초대 코드 목록(쉼표 구분). `CODE` = 평생(`LC1V…`), `CODE:30` = 지금부터 30일(`LC1M…`). 대문자·숫자만 남겨 비교(하이픈·공백 무시). **코드 값은 이 환경변수에만 둔다 — 저장소·프론트엔드에 적지 않는다** |
| `SUPABASE_URL` | (선택) 기본값 `https://zwdzrmyaflljjwspfkdy.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | Pro 전용 파일 비공개 버킷 `pro-files`의 서명 URL 발급용. 서버에서만 사용(Secret) |
| `LICENSE_SECRET` | **비워 둘 것** — 비워 두면 `TOSS_SECRET_KEY`에서 키를 파생한다. 새로 넣으면 그 전에 발급한 이용권 코드(결제 코드 포함)가 전부 무효 |

- catch-all 오류 응답에서 내부 `detail`을 제거하고 서버 로그(`console.error`)에만 남긴다.
- `clientIp()`는 Vercel이 덮어쓰는 `x-vercel-forwarded-for`를 우선하고, `x-vercel-id`가 있으면 `x-real-ip`, Cloudflare Workers(`cf-ray`)일 때만 `cf-connecting-ip`, 그 밖에는 `x-forwarded-for`의 오른쪽 값을 쓴다.

- 결제 직후 화면에 크게 보여 주고 `이용권 코드 복사` 버튼을 제공합니다.
- 나중에 「이용권 코드로 Pro 복원」에 넣으면 어느 기기에서든 Pro가 열립니다.
- 코드는 서버에 저장하지 않으므로 **분실하면 다시 받을 수 없습니다**(아래 '남은 일' 참고).

---

## 1단계 · 서버 배포 + 시크릿 키 넣기

### A. Cloudflare Workers (권장 · 무료 · 5분)

1. <https://dash.cloudflare.com> 가입 → 왼쪽 **Workers & Pages** → **Create** → **Worker** → 이름 `lessoncard-api` → **Deploy**
2. **Edit code** → 편집기에 `serverless/confirm.js` **전체를 붙여넣기** → **Deploy**
3. 주소 확인: `https://lessoncard-api.<계정이름>.workers.dev/health` → `{"ok":true,...}` 가 보이면 성공
4. **Settings → Variables and Secrets**
   - `TOSS_SECRET_KEY` = 토스 개발자센터의 **시크릿 키**(`live_sk_…`, 심사 전이면 `test_sk_…`) · **Secret으로 저장**
   - (선택) `LICENSE_SECRET` = 아무 긴 문자열 — 비워 두면 `TOSS_SECRET_KEY`에서 자동 생성
   - (선택) `ALLOWED_ORIGINS` = 추가로 허용할 주소(쉼표 구분). `https://lessoncard.kr`은 기본 포함
   - (선택) `OPENAI_API_KEY` = 학부모 카톡 AI 맞춤 답장용 OpenAI 키 · **Secret으로 저장**(없어도 사이트는 템플릿으로 정상 동작)
5. 저장 후 **Deploy** 한 번 더 (환경변수 반영)

> 시크릿 키는 이 서버에만 둡니다. `index.html`, GitHub, 메신저 어디에도 붙이지 마세요.

### B. Vercel로 올리는 경우

`serverless/vercel` 폴더를 프로젝트 루트로 올리면 `/api/confirm` · `/api/license` · `/api/reply` · `/api/health`로 붙습니다.
같은 이름의 환경변수(`TOSS_SECRET_KEY`, `OPENAI_API_KEY` 등)를 Project Settings → Environment Variables에 넣고 Redeploy 하세요.

---

## 2단계 · `index.html` 세 줄 채우기

`index.html` 안 `TOSS_LIVE_ENABLED` 근처:

```js
var TOSS_LIVE_ENABLED = true;                                  // ← 켜기
var TOSS_CLIENT_KEY = 'live_ck_…';                             // ← 클라이언트 키 (공개돼도 되는 키)
var TOSS_API_BASE = 'https://lessoncard-api.xxxx.workers.dev'; // ← 1단계에서 받은 주소
```

- 클라이언트 키 위치: 토스 **개발자센터 > API 키 > API 개별 연동 키** → 상점 `q_lessonfv7y` 선택 → **클라이언트 키**(`live_ck_…`)
  - `test_ck_…`로 먼저 넣으면 **실제 돈이 나가지 않는 테스트 결제**로 전 과정을 확인할 수 있습니다(권장).
- 저장(커밋·푸시)하면 라이브에 반영됩니다. 이때부터:
  - Pro 버튼 → 토스 결제창(카드·카카오페이·토스페이)
  - 결제 성공 → `https://lessoncard.kr/?toss_status=success&paymentKey=…&orderId=…&amount=…` 로 돌아와 자동 승인 → Pro 해금 + 이용권 코드 표시
  - 실패·취소 → 모달에 사유 표시
  - 모달 하단에 **이용권 코드로 Pro 복원** 입력칸이 나타남

### 테스트 순서 (테스트 키)

1. 폰에서 `lessoncard.kr` → `Pro 요금제` → `1개월 이용권` → 토스 테스트 결제
2. 돌아온 화면: `결제가 완료됐어요 · Pro가 열렸습니다` + 이용권 코드, 배지 `Pro · 30일 남음`
3. 새로고침해도 Pro 유지 → 시크릿 창(다른 기기 흉내)에서 코드 입력 → Pro 열림
4. 토스 상점관리자 → 결제내역에서 테스트 결제 확인 → **테스트 결제는 취소(환불)** 처리

---

## 3단계 (선택) · 유료 전환 스위치

지금은 `BETA_OPEN = true`라서 **모든 방문자가 Pro를 무료로** 씁니다. 이 상태에서는 결제를 열어도 살 이유가 없습니다.

```js
var BETA_OPEN = false;   // 신규 방문자는 Free(월 3장)
```

- 이미 무료로 써 온 원장님들이 갑자기 잠기지 않도록, `BETA_GRACE_UNTIL`(기본 `2027-02-28`)까지 기존 베타 사용자는 자동으로 Pro가 됩니다. 날짜를 바꾸거나 `''`로 두면 즉시 Free로 내려갑니다.
- 이 스위치는 **매출·체험 정책이 걸린 결정**이므로 사용자 확인 후에 켜는 것이 좋습니다.

---

## 남은 일 (결제를 연 뒤 개선할 것)

1. **이용권 코드 보관** — 지금은 결제 직후 화면과 그 기기 localStorage에만 남습니다. 이메일(또는 카카오 알림톡)로 코드를 보내려면 메일 발송 서비스가 하나 더 필요합니다. 결제 시 `customerEmail`을 받도록 바꾸면 토스가 결제 영수증을 보내 줍니다.
2. **환불·취소** — 환불규정(7일 전액 / 이후 일할)에 맞춘 취소 API(`POST /v1/payments/{paymentKey}/cancel`)와 코드 회수 절차가 아직 없습니다. 지금은 상점관리자에서 수동 취소.
3. **웹훅** — 결제 상태 변경(취소·부분취소)을 서버가 자동 반영하려면 토스 웹훅 등록.
4. **정기결제(자동 갱신)** — 지금은 1개월·1년 **단건 결제**입니다. 자동 갱신을 원하면 빌링키 발급 흐름을 따로 붙여야 합니다.
5. **악용 방지** — 서버에 요청 제한(rate limit)과 결제 로그 저장소를 두는 것이 좋습니다. 코드 서명 덕분에 코드 위조는 불가능하지만, 승인 요청 자체는 제한이 없습니다.
