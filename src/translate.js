// Share model sessions between cards; allow a failed initialization to be retried.
const translators = new Map();
let detector;
export async function translateSentence(text, hint) {
    if (!globalThis.Translator) throw new Error('이 Chrome에서는 기기 내 번역을 사용할 수 없습니다.');
    let lang = hint;
    if (!lang) {
        if (!globalThis.LanguageDetector) throw new Error('이 Chrome에서는 원문 언어를 확인할 수 없습니다.');
        detector ??= LanguageDetector.create().catch(error => { detector = undefined; throw error; });
        const [match] = await (await detector).detect(text);
        if (!match || match.detectedLanguage === 'und') throw new Error('원문 언어를 인식하지 못했어요.');
        lang = match.detectedLanguage;
    }
    if (lang.split('-')[0] === 'ko') return '';
    if (!translators.has(lang)) {
        const session = Translator.create({sourceLanguage:lang, targetLanguage:'ko'})
            .catch(error => { translators.delete(lang); throw error; });
        translators.set(lang, session);
    }
    const translator = await translators.get(lang);
    return (await translator.translate(text)).trim();
}
