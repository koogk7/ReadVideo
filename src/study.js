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

function show(name, title) {
    clearTimeout(wakeup);
    view = name;
    for (const section of ['entry', 'library', 'review']) $(section).hidden = section !== name;
    $('study-title').textContent = title;
    $('study-message').textContent = '';
    if (!$('study').open) $('study').showModal();
}

export function addExpression(example, query) {
    show('entry', '단어 저장');
    $('entry').reset();
    $('example').textContent = example;
    $('term').value = (query && example.toLocaleLowerCase().includes(query.toLocaleLowerCase())
        ? query : example).slice(0, 300);
    $('term').focus();
    $('term').select();
}

function library(message = '') {
    show('library', '단어장');
    const all = cards();
    const due = all.filter(card => card.due <= Date.now());
    $('practice').textContent = '복습 시작 (' + due.length + ')';
    $('practice').disabled = !due.length;
    $('cards').replaceChildren();
    for (const card of all) {
        const item = document.createElement('li');
        const remove = document.createElement('button');
        remove.textContent = '삭제';
        remove.onclick = () => {
            if (window.confirm('‘' + card.term + '’ 카드를 삭제할까요?')) {
                localStorage.removeItem(prefix + card.id);
                library();
            }
        };
        item.append(card.term + ' · ' + card.meaning, remove);
        $('cards').append(item);
    }
    const next = all[due.length];
    if (next) wakeup = setTimeout(() => library(), Math.min(2147483647, Math.max(1, next.due - Date.now())));
    $('study-message').textContent = message || (all.length ? '' : '자막 옆의 ＋를 눌러 첫 단어를 저장하세요.');
}

$('entry').onsubmit = event => {
    event.preventDefault();
    const term = $('term').value.trim(), meaning = $('meaning').value.trim();
    if (!term || !meaning) {
        $('study-message').textContent = '단어와 뜻을 입력하세요.';
        return;
    }
    const card = {id: crypto.randomUUID(), term, meaning, example: $('example').textContent,
        due: Date.now(), days: 0};
    try {
        localStorage.setItem(prefix + card.id, JSON.stringify(card));
    } catch {
        $('study-message').textContent = '카드를 저장할 공간이 부족하거나 저장소를 사용할 수 없습니다.';
        return;
    }
    library('단어를 저장했어요.');
};

function practice() {
    current = cards().find(card => card.due <= Date.now());
    if (!current) return library('지금 복습할 카드를 모두 마쳤어요.');
    show('review', '카드 복습');
    $('prompt').textContent = current.term;
    $('definition').textContent = current.meaning;
    $('context').textContent = current.example;
    $('answer').hidden = true;
    $('reveal').hidden = false;
    $('reveal').focus();
}

$('reveal').onclick = () => {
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
            localStorage.setItem(key, JSON.stringify(card));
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
    if (!$('study').open || (event.key && !event.key.startsWith(prefix))) return;
    if (view === 'library') library();
    if (view === 'review' && (!event.key || event.key === prefix + current?.id)) practice();
});
