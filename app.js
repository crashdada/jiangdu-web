'use strict';

import { huZi, fan, multiplier, groupHuZi, tileFacts } from './engine.js';
import { PROSE_PROMPT, NAMES_PROMPT, ROT_PROMPT, FLOWER_PROMPT } from './prompts.js';
import { parseProse, parseOrderedNames, mergeNames } from './parse.js';
import { detect as yoloDetect, warmup as yoloWarmup } from './yolo.js';
import { groupDetections, isUpsideDown } from './group.js';
import { HONOR_CODES as HONORS, FLOWERS, CN_DIGITS as CN, tileLabel, flowerCodeOf } from './tiles.js';

/* ============ 展示用文字 ============ */

function kindLabel(k) {
  return { PAIR: '对子', MING_KE: '碰', AN_KE: '暗刻', MING_GANG: '明杠', AN_GANG: '暗杠' }[k];
}

/* ============ 状态 ============ */

const SEATS = ['庄 东/春', '下家 南/夏', '对家 西/秋', '末家 北/冬'];
const WINDS = ['东', '南', '西', '北'];

const state = {
  groups: [],
  flowers: [],
  seat: null,
  roundWind: null,
  settings: loadSettings(),
  lastRot: null,
  lastBaseCanvas: null,
  lastDeg: 0,
  previewOpen: true,
  busy: false,
  engineUsed: null,
};

function isScorableTile(code) {
  return Boolean(code && code !== 'JOKER' && code !== 'BACK');
}

function loadSettings() {
  let raw = {};
  try { raw = JSON.parse(localStorage.getItem('jd_settings') || '{}'); } catch (e) { raw = {}; }
  return {
    base: raw.base || 'https://api.deepseek.com',
    model: raw.model || 'deepseek-flash',
    key: raw.key || '',
    engine: raw.engine || 'yolo',   // yolo = 本地识别；cloud = 走大模型
  };
}

function saveSettings() {
  localStorage.setItem('jd_settings', JSON.stringify(state.settings));
}

/* 门风与对应花是同一条位置关系：庄=东+春、下家=南+夏、对家=西+秋、末家=北+冬 */
function seatWind() { return state.seat == null ? null : HONORS[state.seat]; }
function ownFlower() { return state.seat == null ? null : FLOWERS[state.seat].code; }

function currentHand() {
  const sw = seatWind();
  const rw = state.roundWind == null ? null : HONORS[state.roundWind];
  // 还没选牌名或非算分占位（百搭/牌背）的组不参与算分
  const groups = state.groups
    .filter((g) => isScorableTile(g.tile))
    .map((g) => {
      const tags = [];
      if (sw && g.tile === sw) tags.push('MEN_FENG');
      if (rw && g.tile === rw) tags.push('QUAN_FENG');
      return { ...g, fan: tags };
    });
  return { groups, flowers: state.flowers.slice(), ownFlower: ownFlower() };
}

/* ============ 渲染 ============ */

const $ = (id) => document.getElementById(id);

function render() {
  const hand = currentHand();
  const hz = huZi(hand);
  const fn = fan(hand);
  const mul = multiplier(fn);

  $('score-num').textContent = hz * mul;
  $('score-sub').textContent = `胡子 ${hz} × 2^${fn} = ×${mul}`;

  // 加组
  const addChips = $('add-chips');
  addChips.innerHTML = '';
  ['PAIR', 'MING_KE', 'AN_KE', 'MING_GANG', 'AN_GANG'].forEach((k) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = kindLabel(k);
    b.onclick = () => openPicker(k);
    addChips.appendChild(b);
  });

  // 组列表
  $('groups-title').textContent = `已录 ${state.groups.length} 组`;
  const box = $('groups');
  box.innerHTML = '';
  if (!state.groups.length) {
    box.innerHTML = '<p class="empty">还没有组。可以拍照识别，也可以手动加。</p>';
  }
  state.groups.forEach((g, i) => box.appendChild(groupCard(g, i)));

  // 花牌
  const fl = $('flower-chips');
  fl.innerHTML = '';
  FLOWERS.forEach((f) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = f.label;
    b.setAttribute('aria-pressed', state.flowers.includes(f.code) ? 'true' : 'false');
    b.onclick = () => {
      const k = state.flowers.indexOf(f.code);
      if (k >= 0) state.flowers.splice(k, 1); else state.flowers.push(f.code);
      render();
    };
    fl.appendChild(b);
  });

  // 模型只说"花，几张"没说哪张时，用这个占位块显示出来（它已经计了 4 胡/张）
  const anyCount = state.flowers.filter((f) => f === 'any').length;
  if (anyCount > 0) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = `花 ${anyCount} 张（未指明）`;
    b.setAttribute('aria-pressed', 'true');
    b.title = '点一下可以移除';
    b.onclick = () => {
      const k = state.flowers.indexOf('any');
      if (k >= 0) state.flowers.splice(k, 1);
      render();
    };
    fl.appendChild(b);
  }

  // 我是哪家
  const seatBox = $('seat-chips');
  seatBox.innerHTML = '';
  SEATS.forEach((label, i) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = label;
    b.style.fontSize = '12px';
    b.setAttribute('aria-pressed', state.seat === i ? 'true' : 'false');
    b.onclick = () => { state.seat = state.seat === i ? null : i; render(); };
    seatBox.appendChild(b);
  });

  // 圈风
  const windBox = $('wind-chips');
  windBox.innerHTML = '';
  WINDS.forEach((label, i) => {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = label;
    b.setAttribute('aria-pressed', state.roundWind === i ? 'true' : 'false');
    b.onclick = () => { state.roundWind = state.roundWind === i ? null : i; render(); };
    windBox.appendChild(b);
  });

  $('ver').textContent = '0.7.5';
}

function groupCard(g, i) {
  const el = document.createElement('div');
  el.className = 'group';

  const row1 = document.createElement('div');
  row1.className = 'row1';
  const nameTxt = g.tile ? `${kindLabel(g.kind)} ${tileLabel(g.tile)}` : `${kindLabel(g.kind)} ？`;
  const huTxt = isScorableTile(g.tile) ? `${groupHuZi(g)} 胡` : '点此选牌';
  row1.innerHTML = `<span class="name">${nameTxt}</span><span class="hu">${huTxt}</span>`;
  row1.style.cursor = 'pointer';
  row1.onclick = () => openPicker(g.kind, i);
  el.appendChild(row1);

  const row2 = document.createElement('div');
  row2.className = 'row2';

  if (g.jokers > 0) {
    const t = document.createElement('span');
    t.className = 'txt';
    t.textContent = `含百搭 ${g.jokers} 张（按暗刻算）`;
    row2.appendChild(t);
    const minus = document.createElement('button');
    minus.className = 'small-btn';
    minus.textContent = '−';
    minus.onclick = () => {
      g.jokers -= 1;
      if (g.jokers <= 0) { g.jokers = 0; }
      render();
    };
    row2.appendChild(minus);
  }

  const plus = document.createElement('button');
  plus.className = 'small-btn';
  plus.textContent = g.jokers === 0 ? '＋ 加百搭' : '＋';
  plus.onclick = () => {
    g.jokers = Math.min(3, g.jokers + 1);
    // 百搭凑成 3 张就算暗刻；两张的对子（如「六筒+百搭」）仍是对子
    if (g.jokers > 0 && g.kind !== 'PAIR') g.kind = 'AN_KE';
    render();
  };
  row2.appendChild(plus);

  const sp = document.createElement('span');
  sp.className = 'spacer';
  row2.appendChild(sp);

  // 组型错了也能改：按顺序切换
  const kindBtn = document.createElement('button');
  kindBtn.className = 'small-btn';
  kindBtn.textContent = '改类型';
  kindBtn.onclick = () => {
    const order = ['MING_KE', 'AN_KE', 'MING_GANG', 'AN_GANG', 'PAIR'];
    const k = order.indexOf(g.kind);
    g.kind = order[(k + 1) % order.length];
    render();
  };
  row2.appendChild(kindBtn);

  const del = document.createElement('button');
  del.className = 'small-btn';
  del.textContent = '删除';
  del.onclick = () => { state.groups.splice(i, 1); render(); };
  row2.appendChild(del);

  el.appendChild(row2);

  const sw = seatWind();
  const rw = state.roundWind == null ? null : HONORS[state.roundWind];
  const tags = [];
  if (sw && g.tile === sw) tags.push('门风');
  if (rw && g.tile === rw) tags.push('圈风');
  if (tags.length) {
    const t = document.createElement('div');
    t.className = 'tag';
    t.textContent = '计番：' + tags.join(' + ');
    el.appendChild(t);
  }

  return el;
}

/* ============ 选牌 ============ */

let pickingKind = null;
let editingIndex = null;

function openPicker(kind, editIdx) {
  pickingKind = kind;
  editingIndex = typeof editIdx === 'number' ? editIdx : null;
  $('picker-title').textContent = (editingIndex === null ? '选牌 · ' : '改牌 · ') + kindLabel(kind);
  const body = $('picker-body');
  body.innerHTML = '';

  const rows = [
    { head: '万', suit: 'w' },
    { head: '条', suit: 't' },
    { head: '筒', suit: 'b' },
  ];
  rows.forEach((r) => {
    const row = document.createElement('div');
    row.className = 'tile-row';
    const h = document.createElement('span');
    h.className = 'head';
    h.textContent = r.head;
    row.appendChild(h);
    for (let i = 1; i <= 9; i++) {
      const b = document.createElement('button');
      b.className = 'tile';
      b.textContent = CN[i - 1];
      b.onclick = () => pickTile(`${i}${r.suit}`);
      row.appendChild(b);
    }
    body.appendChild(row);
  });

  const row = document.createElement('div');
  row.className = 'tile-row';
  const h = document.createElement('span');
  h.className = 'head';
  h.textContent = '字';
  row.appendChild(h);
  HONORS.forEach((code) => {
    const b = document.createElement('button');
    b.className = 'tile';
    b.textContent = tileLabel(code);
    b.onclick = () => pickTile(code);
    row.appendChild(b);
  });
  body.appendChild(row);

  $('picker').hidden = false;
}

function pickTile(tile) {
  if (editingIndex !== null && state.groups[editingIndex]) {
    state.groups[editingIndex].tile = tile;
  } else {
    state.groups.push({ kind: pickingKind, tile, jokers: 0 });
  }
  editingIndex = null;
  $('picker').hidden = true;
  render();
}

/* ============ 云端识别 ============ */


async function apiCall(content, maxTokens) {
  const s = state.settings;
  if (!s.key) throw new Error('还没填 API Key，点右上角「设置」');
  const res = await fetch(s.base.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + s.key,
    },
    body: JSON.stringify({
      model: s.model,
      temperature: 0,
      max_tokens: maxTokens || 1500,
      thinking: { type: 'disabled' },
      messages: [{ role: 'user', content }],
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  const j = JSON.parse(text);
  const c = j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
  if (!c) throw new Error('模型正文为空');
  return c;
}

function imageContent(dataUrl) {
  return { type: 'image_url', image_url: { url: dataUrl } };
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片读取失败'));
    img.src = src;
  });
}

function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error('文件读取失败'));
    r.readAsDataURL(file);
  });
}

function canvasOf(img, maxSide) {
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}

function rotateCanvas(src, deg) {
  const rad = (deg * Math.PI) / 180;
  const swap = deg === 90 || deg === 270;
  const c = document.createElement('canvas');
  c.width = swap ? src.height : src.width;
  c.height = swap ? src.width : src.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate(rad);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}

function jpeg(canvas, q) {
  return canvas.toDataURL('image/jpeg', q || 0.92);
}

async function detectRotation(canvas) {
  try {
    const small = canvasToSmall(canvas, 700);
    const txt = await apiCall(
      [{ type: 'text', text: ROT_PROMPT }, imageContent(jpeg(small))],
      8
    );
    if (txt.includes('270')) return 270;
    if (txt.includes('180')) return 180;
    if (txt.includes('90')) return 90;
    return 0;
  } catch (e) {
    return 0;
  }
}

function canvasToSmall(canvas, maxSide) {
  const s = Math.min(1, maxSide / Math.max(canvas.width, canvas.height));
  const c = document.createElement('canvas');
  c.width = Math.round(canvas.width * s);
  c.height = Math.round(canvas.height * s);
  c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
  return c;
}

async function isUpright(canvas) {
  try {
    const txt = await apiCall(
      [
        { type: 'text', text: '图中麻将牌上的汉字现在是正立的吗？只回答「是」或「否」。' },
        imageContent(jpeg(canvasToSmall(canvas, 700))),
      ],
      8
    );
    return !txt.includes('否');
  } catch (e) {
    return true;
  }
}

function kindOf(s) {
  const m = { 碰: 'MING_KE', 明刻: 'MING_KE', 暗刻: 'AN_KE', 刻: 'AN_KE', 明杠: 'MING_GANG', 暗杠: 'AN_GANG', 对子: 'PAIR' };
  return m[(s || '').trim()] || null;
}

function fixKind(kind, count) {
  if (count < 2 || count > 4) return kind;
  const expect = { PAIR: 2, MING_KE: 3, AN_KE: 3, MING_GANG: 4, AN_GANG: 4 }[kind];
  if (count === expect) return kind;
  if (count === 2) return 'PAIR';
  if (count === 3) return kind === 'AN_GANG' || kind === 'AN_KE' ? 'AN_KE' : 'MING_KE';
  return kind === 'AN_GANG' || kind === 'AN_KE' ? 'AN_GANG' : 'MING_GANG';
}

function tileOf(s) {
  const t = (s || '').trim();
  const honors = { 东风: 'E', 南风: 'S', 西风: 'W', 北风: 'N', 红中: 'Z', 中: 'Z', 发财: 'F', 发: 'F', 白板: 'B', 白: 'B' };
  if (honors[t]) return honors[t];
  for (let i = 0; i < 9; i++) {
    if (t.length === 2 && t[0] === CN[i]) {
      const suit = { 筒: 'b', 饼: 'b', 条: 't', 索: 't', 万: 'w', 萬: 'w' }[t[1]];
      return suit ? `${i + 1}${suit}` : null;
    }
  }
  return /^[1-9][wtb]$/.test(t) ? t : null;
}

function flowerOf(s) {
  return flowerCodeOf(s);
}

function parseResult(raw) {
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('模型没有返回 JSON：' + raw.slice(0, 200));
  const json = JSON.parse(raw.slice(a, b + 1));

  const groups = [];
  for (const o of json.groups || []) {
    const rawKind = kindOf(o.kind);
    if (!rawKind) continue;
    let names = Array.isArray(o.tiles) ? o.tiles.slice() : [];
    if (!names.length && o.tile) {
      const n = Math.min(4, Math.max(1, o.count || 3));
      names = Array(n).fill(o.tile);
    }
    if (!names.length) continue;
    const isJoker = (s) => ['百搭', '百搭牌'].includes((s || '').trim());
    const jokers = Math.min(4, names.filter(isJoker).length);
    const real = names.map((s) => (s || '').trim()).find((s) => !isJoker(s));
    if (!real) continue;
    const tile = tileOf(real);
    if (!tile) continue;
    const kind = jokers > 0 ? 'AN_KE' : fixKind(rawKind, names.length);
    groups.push({ kind, tile, jokers });
  }

  const flowers = [];
  for (const f of json.flowers || []) {
    const c = flowerOf(f);
    if (c && !flowers.includes(c)) flowers.push(c);
  }
  return { groups, flowers };
}

function drawPreview(canvas, dets) {
  const box = $('preview-box');
  const pc = $('preview-canvas');
  if (!box || !pc || !canvas) return;
  const maxW = 960;
  const scale = Math.min(1, maxW / canvas.width);
  pc.width = Math.round(canvas.width * scale);
  pc.height = Math.round(canvas.height * scale);
  const ctx = pc.getContext('2d');
  ctx.drawImage(canvas, 0, 0, pc.width, pc.height);

  const fontSize = Math.max(12, Math.round(16 * scale));
  ctx.font = `bold ${fontSize}px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.lineWidth = Math.max(2, Math.round(2.5 * scale));

  for (const d of dets || []) {
    const x0 = d.box[0] * scale;
    const y0 = d.box[1] * scale;
    const w = (d.box[2] - d.box[0]) * scale;
    const h = (d.box[3] - d.box[1]) * scale;
    const color = d.tile === 'BACK' ? '#2e7d32' : d.tile === 'JOKER' ? '#d81b60' : '#00c853';
    ctx.strokeStyle = color;
    ctx.strokeRect(x0, y0, w, h);

    const lbl = tileLabel(d.tile);
    const tw = ctx.measureText(lbl).width;
    const lh = fontSize + 4;
    const ly = Math.max(0, y0 - lh);
    ctx.fillStyle = color;
    ctx.fillRect(x0, ly, tw + 8, lh);
    ctx.fillStyle = '#fff';
    ctx.fillText(lbl, x0 + 4, ly + fontSize - 1);
  }

  box.hidden = false;
  pc.hidden = !state.previewOpen;
  const toggleBtn = $('btn-toggle-preview');
  if (toggleBtn) toggleBtn.textContent = state.previewOpen ? '收起识别图' : '展开识别图';
}

async function runLocalYolo(base, initDeg, allowAutoFlip) {
  let deg = ((initDeg % 360) + 360) % 360;
  let upright = deg ? rotateCanvas(base, deg) : base;

  $('rot-hint').textContent = '正在本地 YOLO 识别中（模型加载/推理中）…';
  try {
    let dets = await yoloDetect(upright);
    if (allowAutoFlip && dets.length >= 4 && isUpsideDown(dets)) {
      deg = (deg + 180) % 360;
      upright = deg ? rotateCanvas(base, deg) : base;
      $('rot-hint').textContent = '检测到图片倒置，正在自动转正 180° 重识…';
      dets = await yoloDetect(upright);
    }

    state.lastRot = deg;
    state.lastDeg = deg;
    drawPreview(upright, dets);

    if (dets.length >= 2) {
      const res = groupDetections(dets);
      state.groups = Array.isArray(res) ? res : (res.groups || []);
      state.flowers = res.flowers || [];
      state.engineUsed = '本地 YOLO';
      render();
      updateHint();
      return;
    }
    throw new Error(`检出牌数过少（仅 ${dets.length} 张），未能成组。请尝试点「转 90° / 转 180° 重识」或靠近重拍。`);
  } catch (e) {
    state.engineUsed = null;
    updateHint();
    // 用户明确指定本地 YOLO 时，严禁自动静默回退到云端
    const errMsg = (e && (e.message || e.stack)) || String(e);
    alert('【本地 YOLO 识别异常】\n' + errMsg + '\n\n如需使用云端识别，请点击右上角设置切换为「云端大模型」。');
    if (e && typeof e === 'object') e._alerted = true;
    throw e;
  }
}

async function recognizeFile(file) {
  const url = await fileToDataUrl(file);
  const img = await loadImage(url);
  const base = canvasOf(img, 1600);
  state.lastBaseCanvas = base;

  // 本地 YOLO：完全离线，自动处理竖拍转横与 180° 倒置转正
  if (state.settings.engine !== 'cloud') {
    const initDeg = base.height > base.width ? 90 : 0;
    await runLocalYolo(base, initDeg, true);
    return;
  }

  // 云端模式调用大模型朝向判定
  const deg = state.settings.key ? await detectRotation(base) : 0;
  const upright = deg ? rotateCanvas(base, deg) : base;
  state.lastRot = deg;
  state.lastDeg = deg;

  if (!state.settings.key) {
    throw new Error('未填写云端 API Key。请点击右上角齿轮设置填写 DeepSeek Key。');
  }

  $('rot-hint').textContent = '正在调用云端大模型识别中…';
  state.engineUsed = '云端大模型';

  // 第一次：只问组型和张数（实测四手全对）
  const structTxt = await apiCall([
    { type: 'text', text: PROSE_PROMPT },
    imageContent(jpeg(upright)),
  ], 800);
  const r = parseProse(structTxt);

  // 第二次：按顺序问每组牌名，用来预填（个别会错，用户点一下即可）
  let merged = r.groups;
  try {
    const nameTxt = await apiCall([
      { type: 'text', text: NAMES_PROMPT },
      imageContent(jpeg(upright)),
    ], 1200);
    const names = parseOrderedNames(nameTxt);
    if (names.length) merged = mergeNames(r.groups, names);
  } catch (e) {
    // 预填失败不影响主流程，牌名留空等用户点
  }

  // 结构里有花，才去问是哪一张（直接问它，没花也会硬编一个出来）
  let flowers = r.flowers;
  if (flowers.includes('any')) {
    try {
      const ans = await apiCall([
        { type: 'text', text: FLOWER_PROMPT },
        imageContent(jpeg(upright)),
      ], 60);
      const hit = ['春', '夏', '秋', '冬'].find((f) => ans.includes(f));
      if (hit) {
        const code = flowerCodeOf(hit);
        flowers = flowers.map((f) => (f === 'any' ? code : f));
        if (!flowers.includes(code)) flowers.push(code);
        flowers = [...new Set(flowers)];
      }
    } catch (e) {
      // 认不出就保留「未指明」
    }
  }

  state.groups = merged;
  state.flowers = flowers;
  state.engineUsed = '云端大模型';
  render();

  if (!r.groups.length) alert('模型没认出任何牌组。请确认牌是正面朝上、分组摆好的。');
}

/* ============ 事件绑定 ============ */

function bind() {
  $('btn-settings').onclick = () => {
    // 万一 localStorage 里存了空串，这里再兜一次底
    state.settings.base = state.settings.base || 'https://api.deepseek.com';
    state.settings.model = state.settings.model || 'deepseek-flash';
    $('s-base').value = state.settings.base;
    $('s-model').value = state.settings.model;
    $('s-key').value = state.settings.key;
    $('s-result').textContent = '';
    $('settings').hidden = false;

    const markEngine = () => {
      $('engine-yolo').setAttribute('aria-pressed', state.settings.engine === 'yolo' ? 'true' : 'false');
      $('engine-cloud').setAttribute('aria-pressed', state.settings.engine === 'cloud' ? 'true' : 'false');
      $('engine-hint').textContent = state.settings.engine === 'yolo'
        ? '本地模式不需要 Key，首次使用要下载模型（约 21MB），之后离线可用。'
        : '云端模式需要 Key；分组由大模型判断，牌名可能不准，可点选修正。';
    };
    markEngine();
    $('engine-yolo').onclick = () => { state.settings.engine = 'yolo'; markEngine(); };
    $('engine-cloud').onclick = () => { state.settings.engine = 'cloud'; markEngine(); };
  };
  $('settings-close').onclick = () => { $('settings').hidden = true; };
  $('s-save').onclick = () => {
    state.settings = {
      base: $('s-base').value.trim() || 'https://api.deepseek.com',
      model: $('s-model').value.trim() || 'deepseek-flash',
      key: $('s-key').value.trim(),
      engine: state.settings.engine || 'yolo',
    };
    saveSettings();
    $('settings').hidden = true;
    updateHint();
  };
  $('s-test').onclick = async () => {
    const save = state.settings;
    state.settings = {
      base: $('s-base').value.trim() || 'https://api.deepseek.com',
      model: $('s-model').value.trim() || 'deepseek-flash',
      key: $('s-key').value.trim(),
    };
    $('s-result').textContent = '测试中…';
    try {
      const c = await apiCall('只回复两个字：正常', 32);
      $('s-result').textContent = '连接正常，模型回复：' + c.trim();
    } catch (e) {
      $('s-result').textContent = '失败：' + e.message;
    }
    state.settings = save;
  };

  $('picker-close').onclick = () => { $('picker').hidden = true; };

  $('btn-cam').onclick = () => $('file-cam').click();
  $('btn-pick').onclick = () => $('file-pick').click();

  const onFile = async (ev) => {
    const f = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!f) return;
    if (state.settings.engine === 'cloud' && !state.settings.key) {
      alert('云端识别需要 API Key，请点右上角「设置」填写，或切换为本地识别');
      return;
    }
    setBusy(true);
    try {
      await recognizeFile(f);
    } catch (e) {
      if (!e || !e._alerted) alert('识别失败：' + (e && e.message ? e.message : e));
    } finally {
      setBusy(false);
    }
  };
  $('file-cam').onchange = onFile;
  $('file-pick').onchange = onFile;

  const toggleBtn = $('btn-toggle-preview');
  if (toggleBtn) {
    toggleBtn.onclick = () => {
      state.previewOpen = !state.previewOpen;
      $('preview-canvas').hidden = !state.previewOpen;
      toggleBtn.textContent = state.previewOpen ? '收起识别图' : '展开识别图';
    };
  }

  const rerunRotate = async (delta) => {
    if (!state.lastBaseCanvas || state.busy) return;
    setBusy(true);
    try {
      await runLocalYolo(state.lastBaseCanvas, state.lastDeg + delta, false);
    } catch (e) {
      if (!e || !e._alerted) alert('识别失败：' + (e && e.message ? e.message : e));
    } finally {
      setBusy(false);
    }
  };
  const rot90Btn = $('btn-rot-90');
  if (rot90Btn) rot90Btn.onclick = () => rerunRotate(90);
  const rot180Btn = $('btn-rot-180');
  if (rot180Btn) rot180Btn.onclick = () => rerunRotate(180);

  $('btn-clear').onclick = () => {
    if (!confirm('清空本手牌？')) return;
    state.groups = [];
    state.flowers = [];
    state.seat = null;
    state.roundWind = null;
    state.lastBaseCanvas = null;
    state.lastRot = null;
    state.engineUsed = null;
    const pb = $('preview-box');
    if (pb) pb.hidden = true;
    render();
    updateHint();
  };

  // 万一又卡在旧缓存，点这个：注销 Service Worker、清缓存、带时间戳防缓存重载
  $('btn-update').onclick = async () => {
    try {
      if ('serviceWorker' in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(regs.map((r) => r.unregister()));
      }
      if (window.caches) {
        const keys = await caches.keys();
        await Promise.all(keys.map((k) => caches.delete(k)));
      }
    } catch (e) {
      // 忽略，直接重载
    }
    const u = new URL(location.href);
    u.searchParams.set('_u', String(Date.now()));
    location.replace(u.href);
  };

  const logModal = $('modal-changelog');
  if (logModal) {
    const btnLog = $('btn-changelog');
    if (btnLog) btnLog.onclick = () => { logModal.hidden = false; };
    const btnClose = $('changelog-close');
    if (btnClose) btnClose.onclick = () => { logModal.hidden = true; };
  }
}

function setBusy(v) {
  state.busy = v;
  $('btn-cam').disabled = v;
  $('btn-pick').disabled = v;
  if (v) {
    $('rot-hint').hidden = false;
    $('rot-hint').textContent = '识别中…';
  } else {
    updateHint();
  }
}

function updateHint() {
  const el = $('rot-hint');
  if (state.lastRot == null && !state.engineUsed) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const rotText = state.lastRot != null ? ('图片转正 ' + state.lastRot + '°') : '';
  const engText = state.engineUsed ? (' · ' + state.engineUsed) : '';
  el.textContent = '上次识别：' + rotText + engText;
}

bind();
render();
updateHint();

// 页面加载时就把设置框填好，万一弹层意外露出来也不会是空白的
$('s-base').value = state.settings.base || 'https://api.deepseek.com';
$('s-model').value = state.settings.model || 'deepseek-flash';
$('s-key').value = state.settings.key || '';

// 本地引擎：页面打开就开始下模型，别等用户按拍照才发现要等 20 秒
if (state.settings.engine === 'yolo') {
  setTimeout(() => {
    yoloWarmup().then((ok) => {
      if (!ok) console.warn('YOLO 模型预热失败，将在拍照识别时重试加载');
      else console.log('YOLO 模型就绪');
    });
  }, 1500);
}

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then((reg) => {
      // 有新版本就立刻接管，避免继续跑旧代码
      reg.addEventListener('updatefound', () => {
        const sw = reg.installing;
        if (!sw) return;
        sw.addEventListener('statechange', () => {
          if (sw.state === 'installed' && navigator.serviceWorker.controller) {
            reg.waiting && reg.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
        });
      });
    }).catch(() => {});
  });
}
