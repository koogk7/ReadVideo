(() => {
    if (!/(^|\.)youtube\.com$/.test(location.hostname) || globalThis.readVideoYouTube) return;
    // Use the exact caption request the player made, including its selected
    // translation. The resource observer also sees requests made before the panel opened.
    const ytFiles = new Map();
    const replayed = new Set();
    let activeFile, fileVideo;
    {
        const observer = new PerformanceObserver(list => {
            const videoId = new URLSearchParams(location.search).get('v');
            if (fileVideo !== videoId) { ytFiles.clear(); replayed.clear(); activeFile = null; fileVideo = videoId; }
            for (const entry of list.getEntries()) {
                const url = new URL(entry.name, location.href);
                if (url.origin !== location.origin || url.pathname !== '/api/timedtext' ||
                    !videoId || url.searchParams.get('v') !== videoId) continue;
                const lang = url.searchParams.get('tlang') || url.searchParams.get('lang');
                if (!lang || url.searchParams.has('seq') || url.searchParams.has('rv_source')) continue;
                const id = 'yt:' + lang;
                const cached = ytFiles.get(id);
                if (entry.initiatorType === 'fetch' && replayed.delete(entry.name)) continue;
                if (cached?.url === entry.name) { activeFile = cached; continue; }
                replayed.add(entry.name);
                const file = {url: entry.name, id, label: lang, cues: []};
                ytFiles.set(id, file);
                activeFile = file;
                fetch(url).then(async r => {
                    if (!r.ok) return;
                    const body = await r.text();
                    if (body.trimStart().startsWith('{')) {
                        const events = JSON.parse(body).events || [];
                        const parse = events => events.flatMap(e => {
                            const text = e.segs?.map(s => s.utf8).join('').trim();
                            if (!text || !Number.isFinite(e.tStartMs)) return [];
                            return [{start:e.tStartMs / 1000, end:(e.tStartMs + (e.dDurationMs || 2000)) / 1000, text}];
                        });
                        file.cues = parse(events);
                        const last = file.cues.at(-1);
                        if (url.searchParams.has('tlang') && last && events.at(-1)?.tStartMs / 1000 > last.end + 15) {
                            const original = new URL(url);
                            original.searchParams.delete('tlang');
                            original.searchParams.set('rv_source', 'original');
                            file.status = '번역 자막이 중간에 끝나 원문을 확인하고 있습니다.';
                            const response = await fetch(original);
                            if (!response.ok) throw new Error();
                            const source = parse((await response.json()).events || []);
                            const tail = source.filter(c => c.end > last.end);
                            if (tail.length) {
                                file.cues = file.cues.concat(tail.map(c => ({...c,start:Math.max(last.end,c.start)})));
                                file.status = '번역이 끝나는 ' + new Date(last.end * 1000).toISOString().slice(11,19) +
                                    '부터 원문 자막을 표시합니다.';
                            } else file.status = '유튜브에서 제공한 번역 구간까지 표시합니다.';
                        }
                    } else {
                        const xml = new DOMParser().parseFromString(body, 'application/xml');
                        for (const el of xml.querySelectorAll('p[t],text[start]')) {
                            const ms = el.hasAttribute('t');
                            const start = Number(el.getAttribute(ms ? 't' : 'start')) / (ms ? 1000 : 1);
                            const duration = Number(el.getAttribute(ms ? 'd' : 'dur')) / (ms ? 1000 : 1);
                            const text = el.textContent.trim();
                            if (text) file.cues.push({start, end:start + (duration || 2), text});
                        }
                    }
                }).catch(() => {
                    if (file.status) file.status = '원문을 불러오지 못해 번역이 있는 구간까지 표시합니다.';
                });
            }
        });
        observer.observe({type:'resource', buffered:true});
    }

    globalThis.readVideoYouTube = {ytFiles, get activeFile() { return activeFile; }, get fileVideo() { return fileVideo; }};
})();
