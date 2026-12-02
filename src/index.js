import { savedSentences, saveSentence, setCaptionSource } from './study.js';

const $ = id => document.getElementById(id);
const list = $('list'), language = $('language'), status = $('status');
const windowId = (await chrome.windows.getCurrent()).id;
let port, tabId, generation = 0, state, time = 0, activeRow, selection = [];
const pressed = id => $(id).getAttribute('aria-pressed') === 'true';
const toggle = (id, value) => $(id).setAttribute('aria-pressed', String(value));
const send = message => port?.postMessage({...message, id:state?.id});

setCaptionSource(() => state?.cues || [], () => state?.source?.startsWith('yt:') ? state.source.slice(3) : undefined);

function resetRange() {
    selection = [];
    toggle('repeat', false);
    send({type:'loop'});
}

let saved = savedSentences();
function markSaveButton(button, text) {
    const stored = saved.has(text.trim());
    button.title = stored ? '저장된 문장' : '이 문장 저장';
    button.setAttribute('aria-label', button.title + ' · ' + text);
    button.setAttribute('aria-disabled', String(stored));
    button.textContent = stored ? '✓' : '＋';
}

window.addEventListener('readvideo-cards-changed', () => {
    const previous = saved;
    saved = savedSentences();
    for (const item of list.children) {
        const text = state.cues[item.firstElementChild.dataset.index].text;
        if (previous.has(text.trim()) !== saved.has(text.trim())) markSaveButton(item.lastElementChild, text);
    }
});

function render() {
    const rows = document.createDocumentFragment();
    const query = $('search').value.trim().toLocaleLowerCase();
    for (const [i, cue] of (state?.cues || []).entries()) {
        const at = cue.text.toLocaleLowerCase().indexOf(query);
        if (at < 0) continue;
        const row = document.createElement('button');
        row.className = 'cue';
        row.dataset.index = i;
        if (query) {
            const mark = document.createElement('mark');
            mark.textContent = cue.text.slice(at, at + query.length);
            row.append(cue.text.slice(0, at), mark, cue.text.slice(at + query.length));
        } else row.append(cue.text);
        if (selection.length && cue.start >= Math.min(...selection) && cue.start <= Math.max(...selection)) row.classList.add('range');
        const item = document.createElement('div');
        item.className = 'cue-item';
        const add = document.createElement('button');
        add.className = 'save-cue';
        markSaveButton(add, cue.text);
        add.onclick = () => {
            if (!saved.has(cue.text.trim())) saveSentence(cue.text);
        };
        item.append(row, add);
        rows.append(item);
    }
    list.replaceChildren(rows);
    activeRow = null;
    $('download').disabled = !state?.cues.length;
    status.hidden = false;
    if (!state) return;
    if (state.playbackError) status.textContent = state.playbackError;
    else if (!state.playing) status.textContent = '재생할 영상을 여세요.';
    else if (pressed('repeat') && selection.length < 2) status.textContent = selection.length ? '반복할 끝 자막을 선택하세요.' : '반복할 시작 자막을 선택하세요.';
    else if (state.status) status.textContent = state.status;
    else if (!state.cues.length) status.textContent = state.platform === 'html' ? '이 영상에서 텍스트 자막을 찾지 못했습니다.' : '플레이어에서 자막을 켜고 재생하세요. 화면에 표시되는 자막부터 모읍니다.';
    else if (!list.childElementCount) status.textContent = '검색 결과가 없습니다.';
    else { status.textContent = ''; status.hidden = true; }
    sync();
}

function alignCurrentRow() {
    if (activeRow && pressed('scroll')) {
        list.scrollTop += activeRow.getBoundingClientRect().top - list.getBoundingClientRect().top;
    }
}

function sync() {
    const i = state?.cues.findIndex(c => time >= c.start && time < c.end);
    const row = list.querySelector('[data-index="' + i + '"]');
    if (row === activeRow) return;
    activeRow?.classList.remove('current');
    activeRow = row;
    row?.classList.add('current');
    alignCurrentRow();
}

list.onclick = event => {
    const row = event.target.closest('.cue');
    if (!row || !state) return;
    const cue = state.cues[Number(row.dataset.index)];
    if (!pressed('repeat')) return send({type:'seek', start:cue.start});
    if (selection.length === 2) { selection = []; send({type:'loop'}); }
    selection.push(cue.start);
    if (selection.length === 2) {
        const last = state.cues.find(c => c.start === Math.max(...selection));
        send({type:'loop', start:Math.min(...selection), end:last.end});
    }
    render();
};
$('search').oninput = render;
$('find').onclick = () => { $('search').focus(); render(); };
$('repeat').onclick = () => { if (pressed('repeat')) resetRange(); else toggle('repeat', true); render(); };
$('scroll').onclick = () => {
    const follow = !pressed('scroll');
    toggle('scroll', follow);
    list.classList.toggle('follow', follow);
    alignCurrentRow();
};
$('guide').onclick = () => $('help').showModal();
language.onchange = () => { resetRange(); send({type:'language', value:language.value}); };
$('download').onclick = () => {
    const blob = new Blob([state.cues.map(c => c.text).join('\n\n')], {type:'text/plain;charset=utf-8'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'ReadVideo.txt';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

async function connect() {
    const attempt = ++generation;
    port?.disconnect();
    port = null; state = null; resetRange(); language.replaceChildren(); render();
    status.textContent = '영상 탭을 확인하고 있습니다.';
    const [tab] = await chrome.tabs.query({active:true, windowId});
    if (attempt !== generation || !tab) return;
    tabId = tab.id;
    try {
        const [frame] = await chrome.scripting.executeScript({target:{tabId}, files:['src/service/youtubeTracks.js','src/service/showSubtitle.js']});
        if (attempt !== generation) return;
        const channel = chrome.tabs.connect(tabId, {name:'readvideo', documentId:frame.documentId});
        port = channel;
        channel.onMessage.addListener(msg => {
            if (channel !== port) return;
            time = msg.time;
            if (msg.state) {
                if (state?.id !== msg.state.id || state?.source !== msg.state.source) resetRange();
                state = msg.state;
                const labelsChanged = state.options.length !== language.options.length ||
                    state.options.some((o,i) => language.options[i].value !== o.id || language.options[i].text !== o.label);
                if (labelsChanged) language.replaceChildren(...state.options.map(o => new Option(o.label, o.id)));
                language.value = state.source || '';
                render();
            } else {
                if (state?.source === 'live' && msg.liveStart != null) {
                    const cue = state.cues.find(c => c.start === msg.liveStart);
                    if (cue) cue.end = msg.liveEnd;
                }
                sync();
            }
        });
        channel.onDisconnect.addListener(() => {
            void chrome.runtime.lastError;
            if (channel !== port) return;
            port = null; state = null; resetRange(); language.replaceChildren(); render();
            status.textContent = '영상 연결이 종료되었습니다. 새로고침으로 다시 연결하세요.';
        });
    } catch {
        if (attempt === generation) status.textContent = '영상 탭에서 확장 아이콘을 눌러 연결하세요.';
    }
}
$('reload').onclick = connect;
chrome.tabs.onActivated.addListener(info => { if (info.windowId === windowId) connect(); });
chrome.tabs.onUpdated.addListener((id, change) => { if (id === tabId && change.status === 'complete') connect(); });
connect();
