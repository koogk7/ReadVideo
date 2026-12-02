import { translateSentence } from './translate.js';
import { recommend } from './recommend.js';
const $ = id => document.getElementById(id);
const prefix = 'readvideo.card.';
const day = 86400000;
let current;
let view;
let wakeup;

function cards() {
    return Object.keys(localStorage).filter(key => key.startsWith(prefix))
        .map(key => JSON.parse(localStorage.getItem(key))).sort((a, b) => a.due - b.due);
}

export function savedSentences() {
    return new Set(cards().filter(card => card.kind === 'sentence').map(card => card.term.trim()));
}

let refreshPending = false;
function notifyCardChange() {
    if (refreshPending) return;
    refreshPending = true;
    requestAnimationFrame(() => {
        refreshPending = false;
        window.dispatchEvent(new Event('readvideo-cards-changed'));
    });
}

function readBackup(contents) {
    let backup;
    try {
        backup = JSON.parse(contents);
    } catch {
        throw new Error('읽을 수 없는 JSON 파일입니다.');
    }
    if (backup?.format !== 'readvideo-deck' || backup.version !== 1 || !Array.isArray(backup.cards)) {
        throw new Error('ReadVideo에서 내보낸 문장 보관함 JSON 파일을 선택하세요.');
    }
    return backup.cards.map((card, index) => {
        const {id, term, meaning, example, due, days, kind} = card ?? {};
        const sentence = kind === 'sentence';
        if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
            || typeof term !== 'string' || !term.trim() || (!sentence && term.length > 300)
            || typeof meaning !== 'string' || (!sentence && !meaning.trim()) || (!sentence && meaning.length > 600)
            || typeof example !== 'string' || !Number.isSafeInteger(due) || due < 0
            || !Number.isSafeInteger(days) || days < 0) {
            throw new Error((index + 1) + '번째 카드의 형식이 올바르지 않습니다.');
        }
        return {id, term, meaning, example, due, days, ...(sentence ? {kind, ...languageField(card.sourceLanguage)} : {})};
    });
}

$('export-deck').onclick = () => {
    const backup = {format: 'readvideo-deck', version: 1, cards: cards()};
    const file = new Blob([JSON.stringify(backup)], {type: 'application/json'});
    const link = document.createElement('a');
    link.href = URL.createObjectURL(file);
    link.download = 'ReadVideo-문장 보관함-' + new Date().toISOString().slice(0, 10) + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

$('import-deck').onclick = () => $('deck-file').click();
$('deck-file').onchange = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    let incoming;
    try {
        incoming = readBackup(await file.text());
    } catch (error) {
        $('study-message').textContent = error.message;
        return;
    }

    let added = 0, skipped = 0;
    try {
        await navigator.locks.request('readvideo.deck.import', () => {
            for (const card of incoming) {
                const key = prefix + card.id;
                if (localStorage.getItem(key) !== null) {
                    skipped++;
                    continue;
                }
                localStorage.setItem(key, JSON.stringify(card));
                added++;
            }
        });
    } catch {
        if (added) notifyCardChange();
        library(added + '장을 가져온 뒤 저장이 중단됐어요. 저장 공간을 확인하고 다시 가져오세요.');
        return;
    }
    if (added) notifyCardChange();
    library(added + '장 추가 · 기존 카드 ' + skipped + '장 건너뜀');
};

function show(name, title) {
    clearTimeout(wakeup);
    view = name;
    for (const section of ['library', 'review']) $(section).hidden = section !== name;
    $('study-title').textContent = title;
    $('study-message').textContent = '';
    if (!$('study').open) $('study').showModal();
}

function languageField(value) {
    if (typeof value !== 'string') return {};
    try { return {sourceLanguage:new Intl.Locale(value).baseName}; }
    catch { return {}; }
}

const pending = new Map();
function translateCard(card) {
    if (pending.has(card.id)) return pending.get(card.id);
    const task = translateSentence(card.term, card.sourceLanguage).then(async translation => {
        await navigator.locks.request(prefix + card.id, () => {
            const key = prefix + card.id;
            const saved = JSON.parse(localStorage.getItem(key));
            if (!saved || saved.term !== card.term || saved.meaning) return;
            if (translation) saved.meaning = translation;
            else saved.sourceLanguage = 'ko';
            localStorage.setItem(key, JSON.stringify(saved));
        });
        return translation;
    }).finally(() => pending.delete(card.id));
    pending.set(card.id, task);
    return task;
}

async function showTranslation(card, element) {
    element.replaceChildren();
    if (card.kind !== 'sentence' || card.sourceLanguage === 'ko') return;
    if (card.meaning) { element.textContent = card.meaning; return; }
    element.textContent = '한국어 번역 준비 중…';
    try {
        element.textContent = await translateCard(card);
    } catch (error) {
        if (!element.isConnected) return;
        element.textContent = error.name === 'Error' ? error.message : '기기 내 번역을 준비하지 못했어요.';
        if (globalThis.Translator) {
            const retry = document.createElement('button');
            retry.textContent = '번역 재시도';
            retry.onclick = () => showTranslation(card, element);
            element.append(retry);
        }
    }
}

let getCaptions = () => [];
let getLanguage;
export function setCaptionSource(getter, language) { getCaptions = getter; getLanguage = language; }

export async function saveSentence(text) {
    const term = text.trim();
    if (!term) return;
    try {
        const added = await navigator.locks.request('readvideo.deck.import', () => {
            if (savedSentences().has(term)) return false;
            const lang = /[가-힣]/.test(term) && !/[a-zA-Z]/.test(term) ? 'ko' : getLanguage();
            const card = {kind:'sentence', ...languageField(lang), id:crypto.randomUUID(), term, meaning:'', example:'',
                due:Date.now(), days:0};
            localStorage.setItem(prefix + card.id, JSON.stringify(card));
            if (card.sourceLanguage !== 'ko') void translateCard(card).catch(() => {});
            return true;
        });
        notifyCardChange();
        $('save-feedback').textContent = '';
        if ($('study').open && view === 'library') library(added ? '문장을 저장했어요.' : '이미 저장한 문장이에요.');
    } catch {
        const feedback = $('study').open ? $('study-message') : $('save-feedback');
        feedback.textContent = '문장을 저장하지 못했어요. 저장 공간을 확인하고 다시 시도하세요.';
    }
}

const translationCards = new WeakMap();
const translationObserver = new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) {
        translationObserver.unobserve(entry.target);
        showTranslation(translationCards.get(entry.target), entry.target);
    }
});

function library(message = '') {
    show('library', '문장 보관함');
    const all = cards();
    const due = all.filter(card => card.due <= Date.now());
    $('practice').textContent = '복습 시작 (' + due.length + ')';
    $('practice').disabled = !due.length;
    const picks = recommend(getCaptions(), all.filter(c => c.kind === 'sentence').map(c => c.term));
    $('suggestions').hidden = !picks.length;
    $('picks').replaceChildren(...picks.map(text => {
        const button = document.createElement('button');
        button.textContent = '＋ ' + text;
        button.onclick = () => saveSentence(text);
        return button;
    }));
    translationObserver.disconnect();
    $('cards').replaceChildren();
    for (const card of all) {
        const item = document.createElement('li');
        const remove = document.createElement('button');
        remove.textContent = '삭제';
        remove.onclick = () => {
            if (window.confirm('‘' + card.term + '’ 카드를 삭제할까요?')) {
                localStorage.removeItem(prefix + card.id);
                notifyCardChange();
                library();
            }
        };
        item.append(card.kind !== 'sentence' && card.meaning ? card.term + ' · ' + card.meaning : card.term, remove);
        if (card.kind === 'sentence') {
            const translation = document.createElement('div');
            translation.className = 'card-translation';
            item.append(translation);
            // Translate existing cards as they enter the visible list.
            translationObserver.observe(translation);
            translationCards.set(translation, card);
        }
        $('cards').append(item);
    }
    const next = all[due.length];
    if (next) wakeup = setTimeout(() => library(), Math.min(2147483647, Math.max(1, next.due - Date.now())));
    $('study-message').textContent = message || (all.length ? '' : '자막 옆의 ＋를 눌러 첫 문장을 저장하세요.');
}

function practice() {
    current = cards().find(card => card.due <= Date.now());
    if (!current) return library('지금 복습할 카드를 모두 마쳤어요.');
    show('review', '카드 복습');
    const sentence = current.kind === 'sentence';
    // Hide the last half for active recall, even for a one-word caption.
    const chars = Array.from(current.term);
    $('prompt').textContent = sentence ? chars.slice(0, Math.floor(chars.length / 2)).join('') + ' …' : current.term;
    $('definition').textContent = sentence ? current.term : current.meaning;
    $('context').textContent = current.example;
    $('review-translation').replaceChildren();
    $('answer').hidden = true;
    $('reveal').hidden = false;
    $('reveal').focus();
}

$('reveal').onclick = () => {
    const translation = document.createElement('div');
    $('review-translation').replaceChildren(translation);
    showTranslation(current, translation);
    $('answer').hidden = false;
    $('reveal').hidden = true;
    $('grades').firstElementChild.focus();
};

$('grades').onclick = async event => {
    const grade = event.target.closest('button')?.value;
    if (!grade || !current) return;
    const card = current;
    current = null;
    try {
        await navigator.locks.request(prefix + card.id, () => {
            const key = prefix + card.id;
            const saved = JSON.parse(localStorage.getItem(key));
            if (!saved || saved.due !== card.due) return;
            const factor = {hard: 1.2, good: 2, easy: 3};
            const first = {hard: 1, good: 2, easy: 4};
            card.days = grade === 'again' ? 0 : Math.max(first[grade], Math.ceil(card.days * factor[grade]));
            card.due = Date.now() + (card.days ? card.days * day : 60000);
            localStorage.setItem(key, JSON.stringify({...saved, days:card.days, due:card.due}));
        });
    } catch {
        current = card;
        $('study-message').textContent = '복습 결과를 저장하지 못했어요. 다시 시도하세요.';
        return;
    }
    if ($('study').open && view === 'review') practice();
};

$('deck').onclick = () => library();
$('back').onclick = () => library();
$('practice').onclick = practice;
$('study').onclose = () => clearTimeout(wakeup);
window.addEventListener('storage', event => {
    if (event.key && !event.key.startsWith(prefix)) return;
    notifyCardChange();
    if (!$('study').open) return;
    if (view === 'library') library();
    if (view === 'review' && (!event.key || event.key === prefix + current?.id)) {
        const updated = JSON.parse(event.newValue);
        if (!updated || updated.due !== current?.due) practice();
    }
});
