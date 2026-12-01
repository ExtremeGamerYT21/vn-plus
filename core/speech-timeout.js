/** Local chapters contain several context-sized synthesis passes; remote calls retain the chosen timeout. */
export function chapterTimeout(settings, chapter) {
    if (settings.model !== 'drama-3-local') return settings.timeout;
    const text = String(chapter.body?.text || '').replace(/<\|speaker:\d+\|>|\[[^\]]*\]/g, '');
    return Math.min(600, Math.max(settings.timeout, Math.ceil(text.length / 220) * 60));
}
