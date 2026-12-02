// A SumBasic-style extractive model fitted to this video's captions. Downweight
// words after selecting a sentence so that the next suggestion covers other topics.
export function recommend(cues, saved) {
    const counts = new Map();
    const candidates = [];
    const seen = new Set(saved);
    const common = new Set('a an the and to of is it in i you that this be are on for with so at my your just 그 이 저 수 좀 네 예 아'.split(' '));
    for (const {text} of cues) {
        const sentence = text.trim();
        if (seen.has(sentence) || sentence.length > 240) continue;
        seen.add(sentence);
        const words = sentence.toLowerCase().match(/[\p{L}]+/gu)?.filter(w => !common.has(w)) || [];
        if (words.length < 2) continue;
        const unique = [...new Set(words)];
        for (const word of unique) counts.set(word, (counts.get(word) || 0) + 1);
        candidates.push({sentence, words:unique});
    }
    const picks = [];
    while (picks.length < 3 && candidates.length) {
        let best = 0, high = -1;
        candidates.forEach(({words}, index) => {
            const score = words.reduce((sum, w) => sum + Math.log1p(counts.get(w)), 0) /
                Math.sqrt(words.length) / (1 + Math.abs(words.length - 8) / 10);
            if (score > high) { best = index; high = score; }
        });
        const [pick] = candidates.splice(best, 1);
        picks.push(pick.sentence);
        for (const word of pick.words) counts.set(word, counts.get(word) * 0.2);
    }
    return picks;
}
