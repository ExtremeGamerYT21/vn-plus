import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { registerBridge } from '../server/index.mjs';
import { chapterRequests, SPEECH_DEFAULTS } from '../core/speech-segments.js';

const body = chapterRequests([{ id: 'line', beat: 0, character: 'test', name: 'Test', voice: 'test-voice', text: 'Hello.', synthesisText: 'Hello.' }], SPEECH_DEFAULTS)[0].body;
function fixture(fetcher) {
    const routes = new Map(), router = Object.fromEntries(['get', 'post', 'delete'].map(method => [method, (path, callback) => routes.set(`${method}:${path}`, callback)]));
    registerBridge(router, { readSecret: () => 'FAKE_TRANSPORT_TEST_KEY' }, fetcher);
    return {
        run: (request, response) => routes.get('post:/synthesize')(request, response),
        status: (request, response) => routes.get('get:/status')(request, response),
        request: () => Object.assign(new EventEmitter(), { user: { directories: { secrets: 'transport-test-user' } }, body: { model: 's2.1-pro-free', body } }),
        response: () => Object.assign(new EventEmitter(), { statusCode: 200, destroyed: false, headersSent: false, chunks: [], headers: {},
            status(code) { this.statusCode = code; return this; }, json(value) { this.value = value; return this; },
            set(headers) { Object.assign(this.headers, headers); return this; }, flushHeaders() { this.headersSent = true; },
            write(chunk) { this.chunks.push(Buffer.from(chunk)); return true; }, end(value) { if (value) this.chunks.push(Buffer.from(value)); this.ended = true; } }),
    };
}
const response = (body, type = 'text/event-stream', status = 200) => ({ ok: status < 400, status, headers: new Headers({ 'Content-Type': type, 'Retry-After': '2' }), body });

test('bridge status identifies an injected transport without exposing credentials', () => {
    const h = fixture(async () => response(Readable.from([]))), result = h.response();
    h.status(h.request(), result); assert.equal(result.value.transport, 'custom');
    assert.equal(JSON.stringify(result.value).includes('FAKE_TRANSPORT_TEST_KEY'), false);
});

test('Node-readable provider streams preserve every byte through downstream backpressure', async () => {
    const chunks = Array.from({ length: 5 }, (_, index) => Buffer.alloc(65536, index)), upstream = Readable.from(chunks);
    const h = fixture(async () => response(upstream)), result = h.response();
    result.write = function (chunk) { this.chunks.push(Buffer.from(chunk)); queueMicrotask(() => this.emit('drain')); return false; };
    await h.run(h.request(), result);
    assert.equal(result.statusCode, 200); assert.equal(result.ended, true);
    assert.deepEqual(Buffer.concat(result.chunks), Buffer.concat(chunks));
    assert.equal(upstream.destroyed, true);
});

test('rejected and malformed provider responses destroy unread Node bodies', async () => {
    for (const [type, status] of [['application/json', 200], ['application/json', 502], ['application/json', 429]]) {
        const upstream = Readable.from(['error details']), h = fixture(async () => response(upstream, type, status)), result = h.response();
        await h.run(h.request(), result);
        assert.equal(result.statusCode, status === 429 ? 429 : 502); assert.equal(upstream.destroyed, true);
        if (status === 429) assert.equal(result.headers['Retry-After'], '2');
    }
});

test('a disconnected client aborts a paused stream and releases its concurrency slot', { timeout: 2000 }, async () => {
    const streams = [], h = fixture(async () => { const stream = Readable.from(['first', 'second']); streams.push(stream); return response(stream); });
    const request = h.request(), result = h.response();
    result.write = function (chunk) { this.chunks.push(Buffer.from(chunk)); queueMicrotask(() => { this.destroyed = true; this.emit('close'); }); return false; };
    await h.run(request, result); assert.equal(streams[0].destroyed, true);
    const results = Array.from({ length: 5 }, () => h.response());
    await Promise.all(results.map(item => h.run(h.request(), item)));
    assert.ok(results.every(item => item.statusCode === 200 && item.ended));
});

test('provider stream errors become a catchable SSE failure and close the body', async () => {
    const upstream = new Readable({ read() { this.destroy(new Error('Provider socket ended')); } });
    const h = fixture(async () => response(upstream)), result = h.response();
    await h.run(h.request(), result);
    assert.equal(result.ended, true); assert.equal(upstream.destroyed, true);
    assert.match(Buffer.concat(result.chunks).toString(), /event: error/);
});

test('injected Web responses remain compatible and unread bodies are cancelled', async () => {
    let cancelled = false;
    const web = new ReadableStream({ cancel() { cancelled = true; } });
    const h = fixture(async () => new Response(web, { headers: { 'Content-Type': 'application/json' } })), result = h.response();
    await h.run(h.request(), result); assert.equal(result.statusCode, 502); assert.equal(cancelled, true);
    const stream = fixture(async () => new Response('data: complete\n\n', { headers: { 'Content-Type': 'text/event-stream' } })), success = stream.response();
    await stream.run(stream.request(), success); assert.equal(Buffer.concat(success.chunks).toString(), 'data: complete\n\n');
});
