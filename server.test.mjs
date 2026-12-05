import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

async function listen(server, context) {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  context.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
  }));
  return 'http://127.0.0.1:' + server.address().port;
}

test('игра: демо, раунды и интеграция с Ollama', async (t) => {
  const calls = [];
  const replies = [];
  const fakeOllama = createServer(async (request, response) => {
    response.setHeader('content-type', 'application/json');
    if (request.url === '/api/tags') {
      return response.end(JSON.stringify({ models: [{ name: 'test-model:latest' }] }));
    }
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push(JSON.parse(Buffer.concat(chunks).toString()));
    response.end(JSON.stringify({ message: { content: JSON.stringify(replies.shift()) } }));
  });
  const vectorModel = 'tayga_upos_skipgram_300_2_2019';
  const vectorWords = ['парус', 'корабль', 'маяк', 'порт'];
  const fakeVectors = createServer((request, response) => {
    const [, model, term, , format] = decodeURIComponent(request.url).split('/');
    assert.equal(model, vectorModel);
    if (format === 'json') {
      const current = term.replace(/_NOUN$/, '');
      const neighbor = vectorWords[vectorWords.indexOf(current) + 1];
      return response.end(JSON.stringify({ [model]: { [term]: { [neighbor + '_NOUN']: 0.65 } } }));
    }
    const [left, right] = term.split('__');
    if (right === 'абвгд') return response.end('Unknown');
    const cosine = right === 'монета' ? 0.34 : 0.35;
    response.end([cosine, left + '_NOUN', right + '_NOUN', model].join('\t'));
  });
  process.env.OLLAMA_MODEL = 'test-model';
  process.env.OLLAMA_URL = await listen(fakeOllama, t);
  process.env.RUSVECTORES_URL = await listen(fakeVectors, t);
  const { gameServer } = await import('./server.mjs');
  const url = await listen(gameServer(), t);

  async function post(path, body, expectedStatus = 200) {
    const response = await fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(data));
    return data;
  }

  await t.test('интерфейс и статические файлы отдаются по HTTP', async () => {
    for (const [path, contentType] of [['/', 'text/html'], ['/style.css', 'text/css'],
      ['/game.js', 'text/javascript'], ['/connection.js', 'text/javascript']]) {
      const response = await fetch(url + path);
      assert.equal(response.status, 200);
      assert.ok(response.headers.get('content-type').startsWith(contentType));
      assert.ok((await response.text()).length > 100);
    }
    const settings = await (await fetch(url + '/api/status')).json();
    assert.deepEqual(settings, {
      ready: true, model: 'test-model', threshold: 60, vectorThreshold: 35, middleCount: 3,
    });
  });

  await t.test('сервер принимает междоменный запрос опубликованного интерфейса', async () => {
    const origin = 'https://chronopose.github.io';
    const response = await fetch(url + '/api/step', {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
        'Access-Control-Request-Private-Network': 'true',
      },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), origin);
    assert.equal(response.headers.get('access-control-allow-private-network'), 'true');
    const allowed = await fetch(url + '/api/status', { headers: { Origin: origin } });
    assert.equal(allowed.headers.get('access-control-allow-origin'), origin);
    const denied = await fetch(url + '/api/status', { headers: { Origin: 'https://example.com' } });
    assert.equal(denied.status, 403);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  });

  await t.test('демо даёт подсказки, принимает и отклоняет цепочки', async () => {
    const { id, start, finish, ...rest } = await post('round', { mode: 'demo' }, 201);
    assert.deepEqual(rest, {});
    assert.notEqual(start, finish);
    const middle = [];
    for (const index of [0, 1, 2]) {
      middle.push((await post('hint', { id, index })).word);
    }
    const warm = await post('check', { id, middle });
    assert.equal(warm.accepted, true);
    assert.equal(warm.links.length, 4);
    assert.equal(warm.links[0].from, start);
    assert.equal(warm.links[3].to, finish);
    const cold = await post('check', { id, middle: ['фонарь', 'кактус', 'монета'] });
    assert.equal(cold.accepted, false);
    await post('step', { id, index: 1, word: middle[1] }, 409);
    const coldStep = await post('step', { id, index: 0, word: 'кактус' });
    assert.equal(coldStep.accepted, false);
    assert.equal(coldStep.links.length, 1);
    for (const [index, word] of middle.entries()) {
      const step = await post('step', { id, index, word });
      assert.equal(step.accepted, true);
      assert.equal(step.links.length, index === 2 ? 2 : 1);
      assert.equal(step.complete, index === 2);
    }
    assert.equal((await post('step', { id, index: 2, word: middle[2] })).complete, true);
    await post('step', { id, index: 2, word: 'кактус' }, 409);
    await post('check', { id, middle: ['ёлка', 'елка', 'кактус'] }, 400);
    await post('check', { id, middle: ['wrong', 'елка', 'кактус'] }, 400);
    await post('hint', { id, index: 3 }, 400);
    await post('check', { id: 'expired', middle }, 404);
    const next = await post('round', { mode: 'demo', previousId: id }, 201);
    assert.notEqual(next.start, start);
    assert.equal(calls.length, 0);
  });

  await t.test('LLM генерирует проверенный раунд и оценивает пары в нужном порядке', async () => {
    const words = ['океан', 'волна', 'ветер', 'облако', 'дождь'];
    const scores = (...values) => ({
      links: values.map((score) => ({ score, reason: 'Пояснение связи.' })),
    });
    replies.push(
      { words: ['океан', 'монета', 'ветер', 'облако', 'дождь'] },
      scores(24, 31, 78, 93),
      { words },
      scores(94, 92, 83, 91),
    );
    const round = await post('round', { mode: 'llm' }, 201);
    assert.deepEqual({ ...round, id: null }, { id: null, start: words[0], finish: words[4] });
    assert.ok(calls.every((call) => call.model === 'test-model' && call.stream === false));
    assert.deepEqual(
      JSON.parse(calls[3].messages[1].content).pairs,
      [['океан', 'волна'], ['волна', 'ветер'], ['ветер', 'облако'], ['облако', 'дождь']],
    );

    const middle = ['море', 'шторм', 'туча'];
    replies.push(scores(92, 60, 85, 95), scores(92, 59, 85, 95), scores(92, 60));
    const accepted = await post('check', { id: round.id, middle });
    assert.equal(accepted.accepted, true);
    assert.deepEqual(accepted.links[1], {
      score: 60, reason: 'Пояснение связи.', from: 'море', to: 'шторм',
    });
    const rejected = await post('check', { id: round.id, middle });
    assert.equal(rejected.accepted, false);
    assert.equal(rejected.links[1].score, 59);
    await post('check', { id: round.id, middle }, 502);
    replies.push(scores(92), scores(88), scores(95, 59), scores(95, 60));
    for (const [index, word] of middle.slice(0, -1).entries()) {
      const step = await post('step', { id: round.id, index, word });
      assert.equal(step.accepted, true);
      assert.equal(step.complete, false);
      assert.equal(calls.at(-1).format.properties.links.minItems, 1);
    }
    const last = { id: round.id, index: 2, word: middle[2] };
    const coldFinish = await post('step', last);
    assert.equal(coldFinish.accepted, false);
    assert.equal(coldFinish.complete, false);
    assert.deepEqual(coldFinish.links.map(({ score }) => score), [95, 59]);
    assert.equal(calls.at(-1).format.properties.links.minItems, 2);
    assert.equal((await post('step', last)).complete, true);
    assert.equal(replies.length, 0);
  });

  await t.test('RusVectōrēs строит раунд и проверяет каждое слово по векторному порогу', async () => {
    const chatCalls = calls.length;
    const { id, finish } = await post('round', { mode: 'vectors' }, 201);
    assert.equal(finish, vectorWords.at(-1));
    const unseen = await post('step', { id, index: 0, word: 'абвгд' });
    assert.equal(unseen.links[0].score, 0);
    assert.equal(unseen.accepted, false);
    const cold = await post('step', { id, index: 0, word: 'монета' });
    assert.equal(cold.links[0].score, 34);
    assert.equal(cold.accepted, false);
    for (const [index, word] of vectorWords.slice(0, -1).entries()) {
      assert.equal((await post('hint', { id, index })).word, word);
      const result = await post('step', { id, index, word });
      assert.equal(result.accepted, true);
      assert.equal(result.complete, index === 2);
      assert.ok(result.links.every(({ score }) => score === 35));
    }
    assert.equal(calls.length, chatCalls);
  });
});
