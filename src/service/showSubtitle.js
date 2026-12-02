(() => {
    if (globalThis.readVideoInstalled) return;
    globalThis.readVideoInstalled = true;
    const youtube = /(^|\.)youtube\.com$/.test(location.hostname);
    const tving = /(^|\.)tving\.com$/.test(location.hostname);
    const netflix = /(^|\.)netflix\.com$/.test(location.hostname);
    let cacheKey, history = [], lastCue, lastTime;
    const key = () => youtube ? location.pathname + (new URLSearchParams(location.search).get('v') || '') :
        netflix ? location.pathname : location.href;

    function readLive(video) {
        const selector = '#movie_player .ytp-caption-segment';
        const lines = Array.from(document.querySelectorAll(selector), el => el.innerText.trim())
            .filter(Boolean).flatMap(line => line.split(/\n+/));
        const snapshot = lines.join('\n');
        const continuous = lastCue && Math.abs(video.currentTime - lastTime) <= 1.5;
        if (continuous && lastCue.snapshot === snapshot) {
            lastCue.end = Math.max(lastCue.end, video.currentTime + 0.25);
            lastTime = video.currentTime;
            return history;
        }
        const before = continuous ? lastCue.snapshot?.split('\n') || [] : [];
        let overlap = Math.min(before.length, lines.length);
        while (overlap && !before.slice(-overlap).every((v,i) => v === lines[i])) overlap--;
        const text = lines.slice(overlap).join('\n');
        const time = video.currentTime;
        if (text && !video.seeking) {
            if (text !== lastCue?.text || Math.abs(time - lastTime) > 1.5) {
                lastCue = history.find(cue => cue.text === text && time >= cue.start - 0.3 && time <= cue.end);
                if (!lastCue) {
                    lastCue = {start: time, end: time + 0.25, text};
                    history.push(lastCue);
                    history.sort((a, b) => a.start - b.start);
                }
            }
            lastCue.snapshot = snapshot;
            lastCue.end = Math.max(lastCue.end, time + 0.25);
        } else {
            lastCue = null;
        }
        lastTime = time;
        return history;
    }

    // Some older HTML players link SRT files through <track>. Chrome
    // exposes native WebVTT cues but reports an error for these files.
    const fileTracks = new WeakMap();
    function fallbackCues(element) {
        if (element.readyState !== HTMLTrackElement.ERROR || !element.src) return [];
        const cached = fileTracks.get(element);
        if (cached?.src === element.src) return cached.cues;
        const entry = {src: element.src, cues: []};
        fileTracks.set(element, entry);
        const seconds = stamp => stamp.replace(',', '.').split(':').reduce((sum, n) => sum * 60 + Number(n), 0);
        fetch(element.src).then(async response => {
            if (!response.ok) return;
            for (const block of (await response.text()).replace(/\r/g, '').split(/\n\s*\n/)) {
                const match = block.match(/(?:^|\n)([\d:]+[.,]\d+)\s+-->\s+([\d:]+[.,]\d+)[^\n]*\n([\s\S]+)/);
                if (match) entry.cues.push({start: seconds(match[1]), end: seconds(match[2]), text: match[3].trim()});
            }
        }).catch(() => {});
        return entry.cues;
    }

    async function loadWebVTT(url) {
        const response = await fetch(url, {signal:AbortSignal.timeout(10000)});
        if (!response.ok) throw new Error('자막 파일을 열 수 없습니다.');
        const cues = [];
        const seconds = stamp => stamp.split(':').reduce((sum,n) => sum*60 + Number(n), 0);
        for (const block of (await response.text()).replace(/\r/g,'').split(/\n[ \t]*\n/)) {
            const match = block.match(/(?:^|\n)((?:\d+:)?\d+:\d{2}\.\d+)\s+-->\s+((?:\d+:)?\d+:\d{2}\.\d+)[^\n]*\n([\s\S]+)/);
            if (!match) continue;
            const start = seconds(match[1]), end = seconds(match[2]);
            const text = new VTTCue(start,end,match[3]).getCueAsHTML().textContent.trim();
            if (end > start && text) cues.push({start,end,text});
        }
        return cues;
    }

    function transcript(video) {
        const rows = document.querySelectorAll('ytd-transcript-segment-renderer, transcript-segment-view-model');
        const cues = [];
        for (const row of rows) {
            const stamp = row.querySelector('.segment-timestamp, [class*="Timestamp"]')?.textContent.trim();
            const text = row.querySelector('.segment-text, [class*="SegmentText"], span[role="text"]')?.textContent.trim();
            if (!text || !/^\d+(?::\d{2}){1,2}$/.test(stamp)) continue;
            const start = stamp.split(':').reduce((total, n) => total * 60 + Number(n), 0);
            if (cues.length) cues.at(-1).end = start;
            cues.push({start, end: Number.isFinite(video.duration) ? video.duration : start + 4, text});
        }
        return cues;
    }

    chrome.runtime.onConnect.addListener(port => {
        if (port.name !== 'readvideo') return;
        let video, loop, seeking = false, selected = '', previous = '', ticks = 0, identity;
        let tracks = [], script = [], nativeTrack, nativeCount, nativeCues = [];
        let lastSnapshot, revision = 0;
        let waitingSince = Date.now();
        let catalog, languageRequest, refreshing = false, requestVersion = 0;
        async function refreshNetflix() {
            if (refreshing) return;
            refreshing = true;
            const version = requestVersion, episode = key(), requested = languageRequest;
            try {
                const result = await chrome.runtime.sendMessage({type:'netflix-tracks', requested, known:catalog?.revision});
                if (version !== requestVersion || episode !== key()) return;
                if (result) {
                    languageRequest = undefined;
                    const unchanged = result.revision && result.revision === catalog?.revision;
                    catalog = {...result, cues:result.cues || (unchanged ? catalog.cues : [])};
                }
            } catch { /* The extension may have been reloaded. */ }
            finally { refreshing = false; }
        }
        let tvTracks, tvFiles = new Map(), tvPending = false, tvRetries = 0;
        async function refreshTving() {
            if (tvTracks?.length || tvPending || tvRetries >= 20) return;
            tvPending = true; tvRetries++;
            const episode = key();
            try {
                const data = await chrome.runtime.sendMessage({type:'tving-tracks'});
                if (key() === episode && Array.isArray(data)) tvTracks = data;
            } finally { tvPending = false; }
        }
        function tvingFile(track) {
            if (!tvFiles.has(track.url)) {
                const entry = {cues:[],status:'전체 자막을 불러오는 중입니다.'};
                tvFiles.set(track.url,entry);
                loadWebVTT(track.url).then(cues => {
                    entry.cues = cues.filter(c => !Number.isFinite(video?.duration) || c.start < video.duration);
                    entry.status = entry.cues.length ? '' : '재생 가능한 구간에 자막이 없습니다.';
                }).catch(() => { entry.status = '선택한 자막 파일을 열 수 없습니다. 새로고침해 주세요.'; });
            }
            return tvFiles.get(track.url);
        }
        let openedTranscript = false;
        const enabled = new Set();
        function releaseTracks() {
            for (const track of enabled) if (track.mode === 'hidden') track.mode = 'disabled';
            enabled.clear();
        }
        async function seek(seconds) {
            if (!video || seeking || !Number.isFinite(seconds)) return;
            const target = video, url = location.href;
            seeking = true;
            try {
                const handled = (netflix || youtube) && await chrome.runtime.sendMessage({type: 'player-seek', seconds, url}).catch(() => false);
                if (!handled && target === video && location.href === url) target.currentTime = seconds;
            } finally { seeking = false; }
        }
        function update() {
            const next = document.querySelector(youtube ? '#movie_player video' : netflix ? '.watch-video video, video' : 'video');
            const id = key();
            if (identity !== id || video !== next) {
                releaseTracks();
                video = next;
                identity = id;
                loop = null;
                waitingSince = Date.now();
                nativeTrack = null; catalog = null; languageRequest = undefined; requestVersion++;
                openedTranscript = false; tvTracks = null; tvRetries = 0; tvFiles = new Map();
                tracks = []; script = []; selected = ''; previous = ''; ticks = 0;
            }
            if (cacheKey !== id) {
                history = []; lastCue = null; cacheKey = id;
            }
            const errorView = netflix && document.querySelector('.watch-video--error-view');
            const errorCode = (errorView || null)?.querySelector('.error-page--content--errorCode')?.textContent.match(/\b[A-Z]+[0-9][A-Z0-9-]*\b/i)?.[0];
            const playbackError = errorView ? ('넷플릭스 재생 오류' + (errorCode ? ' (' + errorCode + ')' : '') + '로 자막을 불러올 수 없습니다.') : '';
            const playing = !playbackError && video && (!netflix || /\/watch\/\d+/.test(location.pathname)) &&
                (!youtube || !document.querySelector('#movie_player.ad-showing'));
            const {ytFiles, activeFile, fileVideo} = globalThis.readVideoYouTube || {};
            let cues = [], options = [], source = '';
            if (playing) {
                if (ticks++ % 4 === 0) {
                    tracks = Array.from(video.textTracks).filter(t => ['captions','subtitles'].includes(t.kind));
                    for (const t of tracks) if (t.mode === 'disabled') {
                        t.mode = 'hidden'; enabled.add(t);
                    }
                    if (youtube) {
                        const visible = transcript(video);
                        if (visible.length) script = visible;
                        if (!script.length && !openedTranscript) {
                            const buttons = document.querySelectorAll('ytd-video-description-transcript-section-renderer button, button[aria-label]');
                            const button = Array.from(buttons).find(b => b.closest('ytd-video-description-transcript-section-renderer') ||
                                /^(스크립트 표시|show transcript)$/i.test(b.getAttribute('aria-label') || ''));
                            if (button) { openedTranscript = true; button.click(); }
                        }
                    }
                    if (tving) refreshTving();
                    if (netflix) refreshNetflix();
                }
                options = tracks.map((t, i) => ({id: String(i), label: t.label || t.language || '자막 ' + (i + 1)}));
                if (script.length) options.push({id:'script', label:'유튜브 스크립트'});
                if (youtube) {
                    readLive(video);
                    if (fileVideo === new URLSearchParams(location.search).get('v')) {
                        for (const file of ytFiles.values()) if (file.cues.length) options.push({id:file.id, label:file.label + ' · 전체 자막'});
                    }
                    options.push({id:'live', label:'화면 자막'});
                }
                source = options.find(o => o.id === selected)?.id ??
                    (options.some(o => o.id === activeFile?.id) ? activeFile.id : script.length ? 'script' : tracks.some(t => t.cues?.length) ? String(tracks.findIndex(t => t.cues?.length)) : options.at(-1)?.id);
                if (source === 'live') cues = options.some(o => o.id === activeFile?.id) ? activeFile.cues : history;
                else if (source?.startsWith('yt:')) cues = ytFiles.get(source).cues;
                else if (source === 'script') cues = script;
                else if (tracks[source] && !tracks[source].cues?.length) {
                    const el = Array.from(video.querySelectorAll('track')).find(el => el.track === tracks[source]);
                    if (el) cues = fallbackCues(el);
                } else if (tracks[source]?.cues) {
                    const track = tracks[source];
                    if (track !== nativeTrack || track.cues.length !== nativeCount || ticks % 8 === 1) {
                        nativeTrack = track;
                        nativeCount = track.cues.length;
                        nativeCues = Array.from(track.cues, cue => ({
                            start: cue.startTime,
                            end: cue.endTime,
                            text: cue.getCueAsHTML?.().textContent || cue.text
                        }));
                    }
                    cues = nativeCues;
                }
                if (netflix && catalog) {
                    options = catalog.options;
                    source = catalog.source;
                    cues = catalog.cues;
                }
                if (tving && tvTracks?.length) {
                    options = tvTracks.map(({id,label}) => ({id,label}));
                    const track = tvTracks.find(t=>t.id === selected) || tvTracks.find(t=>t.selected) ||
                        tvTracks.find(t=>/^ko/i.test(t.lang) || t.label.includes('한국어')) || tvTracks[0];
                    source = track.id;
                    cues = tvingFile(track).cues;
                }
                if (loop && !video.paused && video.currentTime >= loop.end) seek(loop.start);
            }
            let status = netflix ? catalog?.status : undefined;
            if (tving && tvTracks?.length && source) {
                const track = tvTracks.find(t=>t.id === source);
                status = track && tvFiles.get(track.url)?.status;
            }
            if (youtube && (source?.startsWith('yt:') || (source === 'live' && cues !== history)))
                status = (source === 'live' ? activeFile : ytFiles.get(source))?.status;
            if (youtube && source === 'live' && cues === history && cues.length) status = '이 언어의 전체 자막을 찾지 못해 재생된 구간을 표시합니다.';
            if (youtube && !script.length && !cues.length) status = openedTranscript ?
                '유튜브에서 전체 스크립트를 불러오는 중입니다.' : '이 영상의 스크립트를 확인하고 있습니다. CC를 켜면 화면 자막도 읽을 수 있습니다.';
            if (netflix && !catalog && !cues.length) status = '작품의 전체 자막과 언어 목록을 확인하고 있습니다.';
            if (netflix && status && !cues.length && Date.now() - waitingSince > 15000 && !catalog?.cues?.length && (!catalog || catalog.source)) {
                status = '전체 자막을 불러오지 못했습니다. 다른 자막 언어를 선택하거나 넷플릭스 탭을 새로고침하세요.';
            }
            const state = {id, status, playbackError, options, source, cues, playing:!!playing, platform:youtube?'youtube':netflix?'netflix':'html'};
            // An in-progress live cue changes its end on every tick. Send that
            // separately so scrolling and keyboard focus survive during speech.
            if (cues !== history && cues.length && (cues !== lastSnapshot?.cues)) {
                const serialized = JSON.stringify(cues);
                if (serialized !== lastSnapshot?.serialized) revision++;
                lastSnapshot = {cues, serialized};
            }
            const signature = JSON.stringify([id, status, playbackError, !!playing, options, source, cues.length,
                source === 'live' && cues === history ? lastCue?.start : revision]);
            const message = {time:video?.currentTime || 0, liveEnd:lastCue?.end, liveStart:cues === history ? lastCue?.start : undefined};
            if (signature !== previous) { message.state = state; previous = signature; }
            port.postMessage(message);
        }
        port.onMessage.addListener(msg => {
            if (msg.id !== key()) return;
            if (msg.type === 'language') {
                selected = msg.value; loop = null;
                if (netflix && selected.startsWith('nf:')) {
                    waitingSince = Date.now();
                    languageRequest = selected.slice(3);
                    requestVersion++;
                    refreshNetflix();
                }
            }
            if (msg.type === 'seek') seek(msg.start);
            if (msg.type === 'loop') {
                loop = msg.end > msg.start ? msg : null;
                if (loop && video) { seek(loop.start); video.play().catch(() => {}); }
            }
        });
        update();
        const timer = setInterval(update, 250);
        port.onDisconnect.addListener(() => { clearInterval(timer); releaseTracks(); lastCue = null; });
    });
})();
