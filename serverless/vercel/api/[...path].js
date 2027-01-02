/**
 * Vercel용 초경량 어댑터 — 같은 저장소의 `serverless/confirm.js`(Worker 본체)를 그대로 사용합니다.
 * Vercel 프로젝트 루트가 `serverless/vercel` 이면 이 파일이 /api/confirm · /api/license · /api/health 로 연결됩니다.
 * confirm.js는 `/confirm` 기준으로 라우팅하므로, 여기서 앞의 `/api` 를 떼고 넘깁니다.
 *
 * 환경변수(Project Settings > Environment Variables):
 *   TOSS_SECRET_KEY (필수), LICENSE_SECRET (선택), ALLOWED_ORIGINS (선택)
 */
import worker from '../../confirm.js';

// 원생별 피드백 일괄 생성(/batch-report)은 원생 8명을 한 번에 생성하므로 응답 시간을 조금 넉넉히 둔다.
export const maxDuration = 60;

export default async function handler(req, res) {
  const proto = req.headers['x-forwarded-proto'] || 'https';

  // /api/confirm -> /confirm, /api -> /
  let path = req.url || '/';
  if (path.startsWith('/api/')) path = path.slice(4);
  else if (path === '/api') path = '/';

  const url = proto + '://' + (req.headers.host || 'localhost') + path;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v == null) continue;
    headers.set(k, Array.isArray(v) ? v.join(',') : String(v));
  }

  let body;
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
  }

  const response = await worker.fetch(new Request(url, { method: req.method, headers, body }), process.env);
  res.status(response.status);
  response.headers.forEach((value, key) => res.setHeader(key, value));
  res.send(Buffer.from(await response.arrayBuffer()));
}
