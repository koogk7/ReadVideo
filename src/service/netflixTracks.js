(() => {
    if (globalThis.readVideoNetflix) return;

    function session() {
        const episode = location.pathname.match(/\/watch\/(\d+)/)?.[1];
        const api = window.netflix?.appContext?.state?.playerApp?.getAPI()?.videoPlayer;
        if (!episode || !api) return {};
        for (const id of api.getAllPlayerSessionIds().slice().reverse()) {
            const player = api.getVideoPlayerBySessionId(id);
            if (String(player?.getMovieId?.()) === episode) return {episode, player};
        }
        return {};
    }

    function timestamp(stamp, tickRate, frameRate) {
        const offset = /^(\d+(?:\.\d+)?)(ms|s|m|h|t|f)$/.exec(stamp);
        if (offset) return Number(offset[1]) * ({ms:0.001, s:1, m:60, h:3600, t:1/tickRate, f:1/frameRate}[offset[2]]);
        if (/^\d+:\d\d:\d\d(?:\.\d+)?$/.test(stamp)) return stamp.split(':').reduce((sum,n) => sum * 60 + Number(n), 0);
        return NaN;
    }

    function parseTTML(text) {
        const xml = new DOMParser().parseFromString(text, 'application/xml');
        const root = xml.documentElement;
        if (root.localName !== 'tt') return null;
        const tickRate = Number(root.getAttribute('ttp:tickRate') || 1);
        const frameRate = Number(root.getAttribute('ttp:frameRate') || 30);
        const cues = [];
        for (const line of xml.getElementsByTagNameNS('*','p')) {
            const start = timestamp(line.getAttribute('begin'), tickRate, frameRate);
            const end = timestamp(line.getAttribute('end'), tickRate, frameRate);
            for (const br of Array.from(line.getElementsByTagNameNS('*','br'))) br.replaceWith(xml.createTextNode('\n'));
            const text = line.textContent.trim();
            if (Number.isFinite(start) && end > start && text) cues.push({start,end,text});
        }
        cues.sort((a,b) => a.start - b.start);
        return {lang:root.getAttribute('xml:lang')?.toLowerCase(), cues};
    }

    // Record only standalone caption file requests. Video/audio byte ranges
    // have a different path. Read the selected text file when the panel opens.
    const files = new Map();
    let pendingSelection, serial = 0;
    function remember(entry) {
        const url = new URL(entry.name);
        if (!url.hostname.endsWith('.nflxvideo.net') || url.protocol !== 'https:' || url.pathname !== '/') return;
        if (files.has(url.href) || !['xmlhttprequest', 'fetch'].includes(entry.initiatorType)) return;
        const ep = location.pathname.match(/\/watch\/(\d+)/)?.[1];
        if (!ep) return;
        const {player} = session();
        const wanted = pendingSelection?.episode === ep && entry.startTime >= pendingSelection.since && entry.startTime - pendingSelection.since < 8000
            ? pendingSelection.track : player?.getTimedTextTrack()?.trackId;
        files.set(url.href, {episode:ep, track:wanted, url:url.href});
        if (files.size > 96) files.delete(files.keys().next().value);
    }
    const observer = new PerformanceObserver(batch => {
        for (const entry of batch.getEntries()) remember(entry);
    });
    observer.observe({type:'resource', buffered:true});

    async function load(file) {
        if (!file.promise) {
            file.promise = fetch(file.url, {credentials:'omit', signal:AbortSignal.timeout(8000)})
                .then(async r => {
                    if (!r.ok || !/xml/i.test(r.headers.get('content-type') || '')) return null;
                    return parseTTML(await r.text());
                }).catch(() => { file.promise = null; return null; });
        }
        return file.promise;
    }

    globalThis.readVideoNetflix = async (requested, known) => {
        const {episode,player} = session();
        if (!player) return null;
        const tracks = player.getTimedTextTrackList().filter(t => !t.isNoneTrack && !t.isForcedNarrative && !t.isImageBased);
        const active = player.getTimedTextTrack();
        const target = tracks.find(t => t.trackId === requested) || tracks.find(t => t.trackId === active?.trackId) ||
            tracks.find(t => t.bcp47 === 'ko') || tracks[0];
        const options = tracks.map(t => ({id:'nf:'+t.trackId, label:t.displayName + (t.rawTrackType === 'CLOSEDCAPTIONS' ? ' [CC]' : '')}));
        if (!target) return {options, source:'', status:'이 작품에서 텍스트 자막을 찾을 수 없습니다.'};
        if (target.trackId !== active?.trackId) {
            pendingSelection = {episode, track:target.trackId, since:performance.now()};
            player.setTimedTextTrack(target);
        }
        const source = 'nf:'+target.trackId;
        const result = {options, source};
        const candidates = Array.from(files.values()).reverse().filter(f => f.episode === episode &&
            (!f.track || f.track === target.trackId));
        for (const file of candidates) {
            if (file.key && known === file.key) return {...result, revision:file.key};
            const data = await load(file);
            if (!data?.cues.length || data.lang?.split('-')[0] !== target.bcp47.toLowerCase().split('-')[0]) continue;
            file.track = target.trackId;
            file.key ||= episode + ':' + (++serial);
            return {...result, revision:file.key, cues:data.cues};
        }
        return {...result, status:'선택한 언어의 전체 자막을 불러오는 중입니다.'};
    };
})();
