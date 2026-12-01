import test from 'node:test';
import assert from 'node:assert/strict';
import { sseEvents } from '../core/fish-stream.js';

test('several valid audio events can arrive in one read larger than the per-event limit', async () => {
    const payload = 'a'.repeat(7 * 1024 * 1024);
    const bytes = new TextEncoder().encode(`data: ${payload}\n\ndata: ${payload}\n\n`);
    const body = new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } });
    let count = 0;
    for await (const event of sseEvents(body)) { assert.equal(event.data.length, payload.length); count++; }
    assert.equal(count, 2);
});

test('a single oversized or fragmented multiline event still fails at the event limit', async () => {
    for (const text of [`data: ${'a'.repeat(13 * 1024 * 1024)}\n\n`, (`data: ${'a'.repeat(1024 * 1024)}\n`).repeat(13) + '\n']) {
        const bytes = new TextEncoder().encode(text); let cursor = 0;
        const body = new ReadableStream({ pull(controller) {
            if (cursor === bytes.length) return controller.close();
            const end = Math.min(bytes.length, cursor + 256 * 1024);
            controller.enqueue(bytes.slice(cursor, end)); cursor = end;
        } });
        await assert.rejects(async () => { for await (const _ of sseEvents(body)) {} }, /event exceeds/);
    }
});
