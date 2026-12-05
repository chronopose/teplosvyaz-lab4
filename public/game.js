import { defaultServerOrigin, parseServerAddress, serverAddressKey } from './connection.js';

const $ = (selector) => document.querySelector(selector);
const form = $('#chain-form');
const inputs = [...form.querySelectorAll('input[name="middle"]')];
const check = $('#check');
const hint = $('#hint');
const next = $('#new-round');
const picker = $('#mode-picker');
const result = $('#result');
const feedback = $('#feedback');
const serverForm = $('#server-form');
const addressInput = $('#server-address');
const connectionFeedback = $('#connection-feedback');
let serverOrigin = '';
let connected = false;

let round;
let roundNumber = 0;
let working = false;
let hintsUsed = new Set();
let step = 0;
let acceptedLinks = [];
let thresholds = { llm: 60, demo: 60, vectors: 35 };
let modelName = '';
let mode = 'demo';

const modes = {
  llm: {
    label: 'Режим LLM',
    description: 'Ollama генерирует задания и оценивает любые пары русских слов.',
    generating: 'Модель составляет задание…',
    checking: 'Модель проверяет слово…',
  },
  demo: {
    label: 'Демо-режим',
    description: 'Готовые задания и небольшой словарь связей. Ollama не требуется.',
    generating: 'Подбираем задание…',
    checking: 'Проверяем слово…',
  },
  vectors: {
    label: 'RusVectōrēs',
    description: 'Задания и оценки по близости слов в модели «Тайга». Введённые слова отправляются в API RusVectōrēs.',
    generating: 'RusVectōrēs подбирает цепочку…',
    checking: 'RusVectōrēs проверяет слово…',
  },
};

async function api(path, body) {
  const options = path === 'status' ? { signal: AbortSignal.timeout(15000) } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(serverOrigin + '/api/' + path, options);
  } catch {
    throw new Error('Нет связи с сервером игры. Проверьте, запущен ли он и разрешён ли доступ к локальной сети для сайта.');
  }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function announce(message = '', error = false) {
  feedback.textContent = message;
  feedback.dataset.error = error;
}

function refreshControls() {
  const canPlay = !working && round && step < inputs.length;
  picker.disabled = working || !connected;
  next.disabled = working || !connected;
  $('#connect-server').disabled = working;
  addressInput.disabled = working;
  check.disabled = !canPlay;
  hint.disabled = !canPlay || hintsUsed.has(step);
  for (const [index, input] of inputs.entries()) {
    const slot = input.closest('.slot');
    input.disabled = !canPlay || index !== step;
    slot.dataset.accepted = Boolean(round && index < step);
    if (round && index === step) slot.setAttribute('aria-current', 'step');
    else slot.removeAttribute('aria-current');
  }
}

async function run(message, operation) {
  working = true;
  refreshControls();
  form.setAttribute('aria-busy', 'true');
  announce(message);
  try {
    await operation();
  } catch (error) {
    announce(error.message, true);
  } finally {
    working = false;
    form.setAttribute('aria-busy', 'false');
    refreshControls();
  }
}

function showMode() {
  const status = $('#mode-status');
  status.dataset.mode = mode;
  status.textContent = modes[mode].label;
  status.title = mode === 'llm' && modelName ? 'Модель Ollama: ' + modelName : '';
  $('#mode-description').textContent = mode === 'llm' && modelName
    ? 'Ollama запускает модель ' + modelName + ' для генерации заданий и проверки слов.'
    : modes[mode].description;
  $('#threshold').textContent = thresholds[mode];
  $('#scale-marker').style.left = thresholds[mode] + '%';
  picker.querySelector('input[value="' + mode + '"]').checked = true;
}

async function startRound({ focus = true, switching = false } = {}) {
  const previous = round;
  if (switching) {
    round = undefined;
    $('#start').textContent = '—';
    $('#finish').textContent = '—';
    $('#round-label').textContent = 'Раунд';
    result.hidden = true;
    for (const input of inputs) {
      input.value = '';
      input.removeAttribute('aria-invalid');
    }
  }
  await run(modes[mode].generating, async () => {
    round = await api('round', { mode, previousId: switching ? undefined : previous?.id });
    roundNumber += 1;
    hintsUsed = new Set();
    step = 0;
    acceptedLinks = [];
    $('#round-label').textContent = 'Раунд ' + roundNumber;
    $('#start').textContent = round.start;
    $('#finish').textContent = round.finish;
    result.hidden = true;
    for (const input of inputs) {
      input.value = '';
      input.removeAttribute('aria-invalid');
    }
    announce();
  });
  if (focus && round && round !== previous) inputs[0].focus();
}

function showResult(attempt) {
  const rejected = attempt?.accepted === false;
  const complete = attempt?.complete === true;
  for (const [index, input] of inputs.entries()) {
    if (rejected && index === step) input.setAttribute('aria-invalid', 'true');
    else input.removeAttribute('aria-invalid');
  }
  const links = rejected ? [...acceptedLinks, ...attempt.links] : acceptedLinks;
  result.dataset.accepted = !rejected;
  $('#result-title').textContent = complete ? 'Цепочка принята'
    : rejected ? 'Слово отклонено' : 'Слово принято';
  $('#result-summary').textContent = complete ? 'Все четыре перехода набрали нужное количество баллов.'
    : rejected ? 'Попробуйте другое слово на этом шаге.'
      : 'Принято слов: ' + step + ' из ' + inputs.length + '.';

  const items = links.map(({ from, to, score, reason }) => {
    const item = document.createElement('li');
    const warm = score >= thresholds[mode];
    item.dataset.warm = warm;
    const heading = document.createElement('div');
    heading.className = 'link-head';
    const words = document.createElement('strong');
    words.textContent = from + ' → ' + to;
    const rating = document.createElement('span');
    const temperature = score >= 80 ? 'Горячо' : warm ? 'Тепло' : 'Холодно';
    rating.textContent = temperature + ' · ' + score + '/100';
    heading.append(words, rating);
    const explanation = document.createElement('p');
    explanation.textContent = reason;
    item.append(heading, explanation);
    return item;
  });
  $('#links').replaceChildren(...items);
  result.hidden = links.length === 0;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (working || !round || step >= inputs.length) return;
  const input = inputs[step];
  const word = input.value.trim();
  if (!/^[а-яё]+(?:-[а-яё]+)*$/iu.test(word)) {
    input.setAttribute('aria-invalid', 'true');
    announce('Введите одно русское слово.', true);
    input.focus();
    return;
  }
  await run(modes[mode].checking, async () => {
    const attempt = await api('step', { id: round.id, index: step, word });
    if (attempt.accepted) {
      input.value = attempt.links[0].to;
      acceptedLinks.push(...attempt.links);
      step += 1;
    }
    showResult(attempt);
    announce(attempt.complete ? 'Цепочка принята.'
      : attempt.accepted ? 'Слово принято.' : 'Слово отклонено. Попробуйте другое.');
  });
  if (step < inputs.length) inputs[step].focus();
  else next.focus();
});

form.addEventListener('input', () => {
  showResult();
  announce();
});

hint.addEventListener('click', async () => {
  if (!round || working || step >= inputs.length || hintsUsed.has(step)) return;
  const index = step;
  await run('Открываем подсказку…', async () => {
    const { word } = await api('hint', { id: round.id, index });
    hintsUsed.add(index);
    announce('Слово из примера для шага ' + (index + 1) + ': «' + word + '».');
  });
});

next.addEventListener('click', () => startRound());

picker.addEventListener('change', (event) => {
  if (working || event.target.value === mode) return;
  mode = event.target.value;
  showMode();
  startRound({ switching: true });
});

async function connect(address, remember = false) {
  const previousOrigin = serverOrigin;
  let success = false;
  connectionFeedback.textContent = 'Проверяем подключение…';
  await run('', async () => {
    serverOrigin = parseServerAddress(address);
    const status = await api('status');
    if (typeof status.ready !== 'boolean' || status.middleCount !== inputs.length) {
      throw new Error('По этому адресу нет совместимого сервера игры.');
    }
    thresholds = { llm: status.threshold, demo: status.threshold, vectors: status.vectorThreshold };
    modelName = status.model;
    mode = status.ready ? 'llm' : 'demo';
    connected = true;
    success = true;
    addressInput.value = serverOrigin;
    if (remember) {
      try {
        localStorage.setItem(serverAddressKey, serverOrigin);
      } catch {
        connectionFeedback.textContent = 'Браузер запретил сохранение адреса.';
      }
    }
  });
  if (!success) {
    serverOrigin = previousOrigin;
    connectionFeedback.textContent = feedback.textContent || 'Сервер недоступен.';
    announce();
    return false;
  }
  if (connectionFeedback.textContent === 'Проверяем подключение…') {
    connectionFeedback.textContent = 'Подключено к ' + serverOrigin;
  }
  showMode();
  await startRound({ focus: false, switching: true });
  return true;
}

serverForm.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!working) connect(addressInput.value, true);
});

refreshControls();
let savedAddress;
try {
  savedAddress = localStorage.getItem(serverAddressKey);
} catch {
  // The address can still be entered for the current page.
}
async function initialize() {
  const defaultAddress = document.body.hasAttribute('data-static-site')
    ? defaultServerOrigin
    : location.origin;
  addressInput.value = savedAddress || defaultAddress;
  if (savedAddress && savedAddress !== defaultAddress && await connect(savedAddress)) return;
  addressInput.value = defaultAddress;
  if (!await connect(defaultAddress)) $('#mode-status').textContent = 'Сервер не подключён';
}

initialize();
