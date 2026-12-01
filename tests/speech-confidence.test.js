import test from 'node:test';
import assert from 'node:assert/strict';
import { alignChapter, confidenceWarnings } from '../core/speech-alignment.js';
import { speechTokens } from '../core/speech-text.js';
import { CharacterRegistry } from '../core/character-registry.js';
import { parsePOV } from '../core/vn-parser.js';
import { compileTimeline } from '../core/scene-timeline.js';
import { DEFAULT_SETTINGS } from '../ui/settings.js';
import { SpeechEngine } from '../renderers/speech-engine.js';
import { chapterTimeout } from '../core/speech-timeout.js';

test('long local batches receive a bounded generation window without changing remote timeouts', () => {
    const chapter = { body: { text: 'word '.repeat(500) } };
    assert.equal(chapterTimeout({ model: 'drama-3-local', timeout: 180 }, chapter), 600);
    assert.equal(chapterTimeout({ model: 's2.1-pro-free', timeout: 180 }, chapter), 180);
    assert.equal(chapterTimeout({ model: 'drama-3-local', timeout: 180 }, { body: { text: 'Hi.' } }), 180);
    assert.equal(chapterTimeout({ model: 'drama-3-local', timeout: 180 }, { body: { text: 'x'.repeat(20000) } }), 600);
});

test('one uncertain narration word is a warning and keeps valid cuts playable', () => {
    const lines = [{ id: 'n', beat: 0, text: 'The door opens.' }];
    const words = ['The', 'door', 'opens'].map((text, i) => ({ text, start: i * .2, end: i * .2 + .15, score: i ? .9 : .3793, stumble: !i }));
    const clips = confidenceWarnings(alignChapter(lines, words, 1), words);
    assert.equal(clips[0].review, false);
    assert.match(clips[0].warnings[0], /1 low-confidence word/);
    assert.equal(clips[0].stumbles[0].text, 'The');
});

test('placeholder times and structural timing errors remain blocked', () => {
    const lines = [{ id: 'n', beat: 0, text: 'The door opens.' }];
    const words = ['The', 'door', 'opens'].map((text, i) => ({ text, start: i * .2, end: i * .2 + .15, score: 0, stumble: true }));
    const clips = confidenceWarnings(alignChapter(lines, words, 1), words);
    assert.equal(clips[0].review, true);
    assert.match(clips[0].reasons.join(' '), /placeholder/);
    const invalid = words.map(word => ({ ...word, score: .3, end: 20 }));
    assert.ok(confidenceWarnings(alignChapter(lines, invalid, 1), invalid)[0].review);
});

test('completed narrator clips with a confidence warning play and reuse their audio', async () => {
    const h = fixture();
    try {
        await h.engine.generate();
        const chapter = h.engine.job.chapters[0];
        assert.equal(chapter.kind, 'narration');
        assert.equal(chapter.clips[0].review, false);
        assert.ok(chapter.clips[0].warnings.length);
        assert.equal(h.engine.lineStatus(0).state, 'ready');
        await h.engine.play(chapter.clips[0].id);
        assert.equal(h.audio.paused, false);
        await h.engine.generate();
        assert.equal(h.calls.length, 2);
    } finally { h.engine.dispose(); }
});

test('manual generation retries only reviewed chapters and preserves ready character audio', async () => {
    const h = fixture();
    try {
        await h.engine.generate();
        const ready = h.engine.job.chapters[1];
        h.engine.job.chapters[0].clips[0].review = true;
        await h.engine.generate({ retryReviewed: false });
        assert.equal(h.calls.length, 2);
        await h.engine.generate();
        assert.equal(h.calls.length, 3);
        assert.equal(h.calls.at(-1).body.reference_id[0], 'narrator-voice');
        assert.equal(h.engine.job.chapters[1], ready);
        assert.equal(h.engine.job.chapters[0].clips[0].review, false);
    } finally { h.engine.dispose(); }
});

function fixture() {
    const settings = structuredClone(DEFAULT_SETTINGS);
    Object.assign(settings.tts, { enabled: true, narratorEnabled: true, narratorDelivery: '', autoPlay: true });
    settings.characters = { narrator: { voiceId: 'narrator-voice' }, nina: { voiceId: 'nina-voice' } };
    const registry = new CharacterRegistry({ inventory: {}, json: async () => null }, settings);
    const timeline = compileTimeline(parsePOV('The door opens.\nNina: "Hello there."').tokens, registry, settings);
    const calls = [], audio = { paused: true, async play() { this.paused = false; }, pause() { this.paused = true; }, removeAttribute() {}, load() {} };
    const engine = new SpeechEngine({ request: async (url, init) => {
        if (url.endsWith('/status')) return Response.json({ configured: true, maxParallelBatches: 5 });
        const request = JSON.parse(init.body); calls.push(request);
        const segments = speechTokens(request.body.text).map((text, i) => ({ text, start: i * .2 + .1, end: i * .2 + .25, score: i ? .9 : .3793, stumble: !i }));
        return new Response(`data: ${JSON.stringify({ audio_base64: btoa('audio'), chunk_seq: 0, chunk_audio_offset_sec: 0, alignment: { segments } })}\n\n`);
    } }, settings, { decode: async () => new Float32Array(44100), audioFactory: () => audio,
        process: async chapter => chapter.clips.filter(clip => !clip.review).map(clip => ({ id: clip.id, samples: new Float32Array(4410), notes: [] })) });
    engine.prepare('confidence-fixture', timeline, registry);
    return { engine, calls, audio };
}
