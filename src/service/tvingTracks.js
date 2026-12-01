(() => {
    // Use the subtitle list accompanying the stream the viewer is playing.
    // TVING supplies separate URLs for a preview and for a subscribed stream.
    let current;
    function remember(data, path) {
        const subtitles = data?.body?.stream?.subtitles;
        if (!Array.isArray(subtitles) || location.pathname !== path) return;
        const tracks = subtitles.flatMap((t,i) => {
            if (!t.url || t.code === 'NONE') return [];
            const url = new URL(t.url,location.href);
            if (url.protocol !== 'https:') return [];
            return [{id:'tv:'+i, label:t.name || t.lang_cd, lang:t.lang_cd,
                selected:t.selected === 'Y', url:url.href}];
        });
        if (tracks.length || current?.path !== path) current = {path,tracks};
    }
    globalThis.readVideoTving = () => current?.path === location.pathname ? current.tracks : null;
    const isInfo=url=>{try{const u=new URL(url,location.href);return u.hostname==='api.tving.com' && /\/media\/stream\/info\/?$/.test(u.pathname);}catch{return false;}};
    const originalFetch=window.fetch;
    window.fetch=function(...args){
        const path = location.pathname;
        const result=Reflect.apply(originalFetch,this,args);
        if(isInfo(args[0]?.url||args[0])) result.then(r=>r.clone().json()).then(data=>remember(data,path)).catch(()=>{});
        return result;
    };
    const open=XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open=function(method,url,...rest){
        const path = location.pathname;
        const result=Reflect.apply(open,this,[method,url,...rest]);
        if(isInfo(url)) this.addEventListener('load',()=>{try{remember(this.responseType==='json'?this.response:JSON.parse(this.responseText),path);}catch{}},{once:true});
        return result;
    };
})();
