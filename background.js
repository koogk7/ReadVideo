chrome.sidePanel.setPanelBehavior({openPanelOnActionClick: true});

// Netflix and YouTube own their playback clocks. Prefer their player seek
// methods when present and fall back to the HTML media element.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (message.type !== 'player-seek' || !Number.isFinite(message.seconds) || !sender.tab) return;
    chrome.scripting.executeScript({
        target: {tabId: sender.tab.id, documentIds: [sender.documentId]},
        world: 'MAIN',
        args: [message.seconds, message.url],
        func: (seconds, url) => {
            if (location.href !== url) return false;
            if (location.hostname.endsWith('.netflix.com')) {
                const api = window.netflix?.appContext?.state?.playerApp?.getAPI()?.videoPlayer;
                const ids = api?.getAllPlayerSessionIds();
                const player = ids?.length && api.getVideoPlayerBySessionId(ids[ids.length - 1]);
                if (player?.seek) {
                    player.seek(Math.round(seconds * 1000));
                    return true;
                }
            }
            const player = document.querySelector('#movie_player');
            if (player?.seekTo) {
                player.seekTo(seconds, true);
                return true;
            }
            return false;
        }
    }).then(results => respond(!!results[0]?.result), () => respond(false));
    return true;
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type !== 'netflix-tracks' || !sender.tab ||
        !/^https:\/\/(?:[\w-]+\.)*netflix\.com\/watch\/\d+/.test(sender.url || '')) return;
    chrome.scripting.executeScript({
        target:{tabId:sender.tab.id, documentIds:[sender.documentId]}, world:'MAIN',
        func:(requested, known) => globalThis.readVideoNetflix?.(requested, known) ?? null,
        args:[msg.requested || null, msg.known || null]
    }).then(rows => respond(rows[0]?.result ?? null), () => respond(null));
    return true;
});

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (msg.type !== 'tving-tracks' || !sender.tab ||
        !/^https:\/\/(?:[\w-]+\.)*tving\.com\/player\//.test(sender.url || '')) return;
    chrome.scripting.executeScript({
        target:{tabId:sender.tab.id, documentIds:[sender.documentId]}, world:'MAIN',
        func:() => globalThis.readVideoTving?.() ?? null
    }).then(rows => respond(rows[0]?.result ?? null), () => respond(null));
    return true;
});
