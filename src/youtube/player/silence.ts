// The silent sound track beside a picture whose sound the TV does not play (pipeline.ts dress):
// - a picture alone on webOS 1-2, a tile's preview without sound (own-player.ts peekStart). Their old player plays a
//   muted video's sound all the same, so none of it is loaded; but a Media Source with no sound buffer at all made a
//   webOS 1.4 TV load the whole app anew some 50 ms after the picture moved (issue #20, 2026-12-23);
// - a video at another speed, its sound the stand-in's (sound.ts), from its start too: the pipeline has both its buffers
//   at every speed, so that one picked, to normal and from it too, goes on in it (pace.ts).
// Its silence is made here, no byte of it asked of anyone: for as far as the picture's buffer reaches, more after each
// append there. A frame of silence is 6 bytes, a second 260.

import { base64Bytes } from '../api/sabr.js';
import { dropped } from '../core/problems.js';
import { bufferedEnd } from './engine.js';

/** The sound's kind: AAC in MP4, as YouTube's own */
export var SILENT_MIME = 'audio/mp4; codecs="mp4a.40.2"';
/** Its samples a second, and a frame's */
var RATE = 44100;
var FRAME = 1024;
/** How far the silence may reach out beside the picture: whole frames, and what the TV rounds */
var SLACK = 4 * FRAME / RATE;
/** Its header (ftyp and moov: one track of AAC-LC, stereo), as ffmpeg writes it for a silent source, and a silent frame */
var HEAD = 'AAAAHGZ0eXBpc281AAACAGlzbzVpc282bXA0MQAAAlttb292AAAAbG12aGQAAAAAAAAAAAAAAAAAAAPoAAAAAAABAAABAAAAAAAAAAAAAAAAAQ' +
    'AAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABv3RyYWsAAABcdGtoZAAAAAMA' +
    'AAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAQEAAAAAAQAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAV' +
    'ttZGlhAAAAIG1kaGQAAAAAAAAAAAAAAAAAAKxEAAAAAFXEAAAAAAAtaGRscgAAAAAAAAAAc291bgAAAAAAAAAAAAAAAFNvdW5kSGFuZGxlcgAA' +
    'AAEGbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADKc3RibAAAAH5zdHNkAAAAAAAAAA' +
    'EAAABubXA0YQAAAAAAAAABAAAAAAAAAAAAAgAQAAAAAKxEAAAAAAA2ZXNkcwAAAAADgICAJQABAASAgIAXQBUAAAAAAH0AAAB9AAWAgIAFEhBW' +
    '5QAGgICAAQIAAAAUYnRydAAAAAAAAH0AAAB9AAAAABBzdHRzAAAAAAAAAAAAAAAQc3RzYwAAAAAAAAAAAAAAFHN0c3oAAAAAAAAAAAAAAAAAAA' +
    'AQc3RjbwAAAAAAAAAAAAAAKG12ZXgAAAAgdHJleAAAAAAAAAABAAAAAQAAAAAAAAAAAAAAAA==';
var SILENT = [0x21, 0x10, 0x04, 0x60, 0x8c, 0x1c];

/** Frames of silence from the from-th on as one fragment (moof, mdat), the track's header before it where first */
export function silence(from: number, frames: number, first: boolean): ArrayBuffer {
    var head = first ? base64Bytes(HEAD) : new Uint8Array(0);
    var bytes = frames * SILENT.length;
    var data = new Uint8Array(head.length + 100 + bytes);
    data.set(head);
    var view = new DataView(data.buffer);
    // moof (92): mfhd (16), traf (68): tfhd (24: its times by the moof's place, each frame's length and size), tfdt
    // (16), trun (20: the frames, their bytes 100 on); then mdat's own 8
    [92, 0x6d6f6f66, 16, 0x6d666864, 0, from + 1, 68, 0x74726166, 24, 0x74666864, 0x020018, 1, FRAME, SILENT.length,
        16, 0x74666474, 0, from * FRAME, 20, 0x7472756e, 1, frames, 100, 8 + bytes, 0x6d646174].forEach(function (n, i) {
        view.setUint32(head.length + 4 * i, n);
    });
    for (var k = 0; k < bytes; k++) {
        data[head.length + 100 + k] = SILENT[k % SILENT.length];
    }
    return data.buffer as ArrayBuffer;
}

/** What keeps silence in sound beside picture, two buffers of source, from media second `from` on: to be called after
 * each update of either. Each look gives the first stretch the picture has and the sound has not, one append at a time;
 * follows: what the picture has no more goes first (left there, a jump's told length cut it with the seek on its way) */
export function silenceBeside(source: MediaSource, picture: SourceBuffer, sound: SourceBuffer, from: number, follows: boolean): () => void {
    // The frame the last silence was given to, and from (none yet: its header goes first)
    var upTo = -1;
    var last = -1;
    // (the last stretch removed: not again, should the TV keep some of it)
    var cut = '';
    return function (): void {
        // (closed or ended meanwhile: its buffers are gone, or whole)
        if (source.readyState !== 'open' || sound.updating) {
            return;
        }
        try {
            var b = picture.buffered;
            var held = sound.buffered;
            if (follows && held.length) {
                var start = b.length ? b.start(0) : Infinity;
                var past = b.length ? b.end(b.length - 1) : 0;
                var heldTo = held.end(held.length - 1);
                var out = held.start(0) < start - SLACK ? [0, Math.min(start, heldTo + 1)] : heldTo > past + SLACK ? [past + FRAME / RATE, heldTo + 1] : null;
                if (out && out.join() !== cut) {
                    cut = out.join();
                    sound.remove(out[0], out[1]);
                    return;
                }
            }
            for (var i = 0; i < b.length; i++) {
                var at = Math.max(b.start(i), from);
                var had = bufferedEnd(held, at, FRAME / RATE);
                // (going on from a frame's end, else from the frame the picture begins in)
                var first = had > at ? Math.round(had * RATE / FRAME) : Math.floor(at * RATE / FRAME);
                // (follows: not past the picture, for the same reason)
                var end = follows ? Math.floor(b.end(i) * RATE / FRAME + 0.01) : Math.ceil(b.end(i) * RATE / FRAME - 0.01);
                // (given already and not kept by the TV: not again until the picture has more)
                if (end > first && !(first === last && end === upTo)) {
                    sound.appendBuffer(silence(first, end - first, upTo < 0));
                    last = first;
                    upTo = end;
                    return;
                }
            }
        } catch (e) {
            // (its buffer full just now: at the next append of the picture's)
            dropped('player', 'the silence beside a picture', e);
        }
    };
}
