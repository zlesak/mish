/**
 * Body limit of an answer save (R42: "zápis odpovědi ≤ 16 KiB"): one answer is at most 1000 characters of text or 20
 * ids, so 16 KiB is generous and caps what a flood of saves can make the app parse. Express path with the parameter
 * (prefix match), the same value as nginx `client_max_body_size 16k` of the answer location
 * (infra/nginx/templates/default.conf.template, tools/ci attempt-write test). The submission keeps the default 100 kB:
 * it may carry every answer a client could not save during a short outage (R48), and refusing it would lose them.
 */
export const ATTEMPT_ANSWER_BODY_LIMIT = '16kb';
export const ATTEMPT_ANSWER_BODY_LIMIT_PATH = '/api/attempts/:attemptId/answers';
