// The pace: a video played faster or slower than normal where the element's own playbackRate does not work. LG's
// web engine ignores playbackRate for Media Source playback on every webOS (its pipeline knows only paused and
// playing), and its own luna setPlayRate refuses a Media Source pipeline, so the engines rescale each video init they
// append instead (containers.ts rescaleInit): the element then plays media seconds at 1x, each holding s content
// seconds (measured on the 2017 TV, H.264 1080p30: 1.47x at 1.5, 1.97x at 2, no frame dropped). The sound cannot be
// sped that way (its pitch would follow): while paced the pipeline's audio buffer holds silence (silence.ts), and a
// stand-in plays the AAC sound stretched in a worker through Web Audio (sound.ts).
//
// Everything the player and the engines think in is content time (the video's own seconds: the progress bar,
// chapters, SponsorBlock, subtitles, resume points, segment times); the element's currentTime, duration, buffered
// and a SourceBuffer's times are media time, o + content / s. o, the origin, is 0 until a speed is picked while a video
// plays: the media at the new pace then goes into the same pipeline past all it holds, content 0 at o, and the picture
// jumps there, nothing torn down or emptied (pipeline.ts keepPipeline; a webOS 6 TV shows black where a pipeline goes).
// This module is the one place that converts between them: the player and the engines read and set the element's times
// through it, and the pipeline's buffers are wrapped (ScaledBuffer) so that the engines' appends, removals, windows
// and offsets stay in content time. At normal speed from a video's start s is 1 and o 0: nothing is wrapped, the
// pipeline is as it always was, and each helper is the element's own property times or over 1, which is that property
// exactly.
//
// Android's web view plays playbackRate as it should (and Android's own player its own speed): there the element's
// rate is set as before and s stays 1 (rescales).

import { android } from '../core/platform.js';
import { rescaleInit } from './containers.js';

/** The factor in force: media time = content time / s (1: normal, nothing converted) */
var s = 1;
/** The origin in force: the media second content 0 lies at (toMedia(0)) */
var o = 0;

/** Whether this device needs the pace rescaled into the media (webOS: its Media Source ignores playbackRate) */
export function rescales(): boolean {
    return !android();
}

/** The factor in force (1: normal) */
export function pace(): number {
    return s;
}

/** Sets the factor for the player's video from now on (1: off). The engine's pipeline must be one made or emptied for
 * it (pipeline.ts dress) */
export function setPace(factor: number): void {
    s = factor > 0 ? factor : 1;
}

/** Sets the origin of the player's pipeline from now on (0: a pipeline fresh or emptied) */
export function setOrigin(at: number): void {
    o = at;
}

/** Whether the element's times are the content's as they are: at normal speed, from a video's start */
export function plainTimes(): boolean {
    return s === 1 && !o;
}

/** The content second at media second t */
export function toContent(t: number): number {
    return (t - o) * s;
}

/** The content seconds that play in t seconds of the media's (a length, not a place) */
export function contentIn(t: number): number {
    return t * s;
}

/** The media second of content second t (Infinity stays) */
export function toMedia(t: number): number {
    return t / s + o;
}

/** Where the element plays, in content seconds */
export function timeOf(v: HTMLMediaElement): number {
    return (v.currentTime - o) * s;
}

/** Moves the element to content second t */
export function seekVideo(v: HTMLMediaElement, t: number): void {
    v.currentTime = t / s + o;
}

/** The element's duration in content seconds (NaN, Infinity as they are) */
export function durationOf(v: HTMLMediaElement): number {
    return (v.duration - o) * s;
}

/** What the element has buffered, in content seconds (paced: one object, read anew at each call: hold it no longer
 * than the next) */
export function bufferedOf(v: HTMLMediaElement): TimeRanges {
    return plainTimes() ? v.buffered : elementRanges.of(v.buffered);
}

/** Content seconds the element plays per second of the clock: its own rate where that works, else the pace */
export function rateOf(v: HTMLMediaElement): number {
    return (v.playbackRate || 1) * s;
}

/** A buffer's ranges in content seconds, as the TimeRanges they are read from (the browser makes a new one at each
 * read of buffered; this is not one more object per read but one kept per buffer, pointed at the latest). What lies
 * before the origin, the media of the pace before, is not among them */
class ScaledRanges {
    length = 0;
    private b: TimeRanges | null = null;
    private past = 0;
    of(b: TimeRanges): TimeRanges {
        this.b = b;
        for (this.past = 0; this.past < b.length && b.end(this.past) <= o; this.past++) { /* the pace before's */ }
        this.length = b.length - this.past;
        return this as unknown as TimeRanges;
    }
    start(i: number): number {
        return toContent((this.b as TimeRanges).start(i + this.past));
    }
    end(i: number): number {
        return toContent((this.b as TimeRanges).end(i + this.past));
    }
}

var elementRanges = new ScaledRanges();

/** A pipeline's buffer as the engines see it while paced, or past an origin (pipeline.ts dress): every time it is told
 * or tells in content seconds, and each of the picture's inits appended rescaled (a copy: an engine may append its init
 * again). What else the engines use passes through */
export class ScaledBuffer {
    private ranges = new ScaledRanges();

    timestampOffset!: number;
    appendWindowStart!: number;
    appendWindowEnd!: number;

    constructor(public sb: SourceBuffer) {
        this.timestampOffset = this.appendWindowStart = 0;
    }

    get updating(): boolean {
        return this.sb.updating;
    }
    get buffered(): TimeRanges {
        return this.ranges.of(this.sb.buffered);
    }
    appendBuffer(data: ArrayBuffer | ArrayBufferView): void {
        if (s !== 1) {
            // (a segment comes back as it is, looked at for its first 8 bytes alone)
            var made = rescaleInit(data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength), s);
            if (made.factor) {
                // (its new timescale is a whole number: from here on the factor that really made)
                s = made.factor;
                data = made.bytes;
            }
        }
        this.sb.appendBuffer(data);
    }
    remove(from: number, to: number): void {
        this.sb.remove(toMedia(from), toMedia(to));
    }
    abort(): void {
        this.sb.abort();
    }
}

/** Its times that are told as well as read, each converted on the way */
['timestampOffset', 'appendWindowStart', 'appendWindowEnd'].forEach(function (name) {
    Object.defineProperty(ScaledBuffer.prototype, name, {
        get: function (this: any): number { return toContent(this.sb[name]); },
        set: function (this: any, t: number): void { this.sb[name] = toMedia(t); }
    });
});

/** Lets go what the pace before left in sb, all of it behind the picture. True: a removal began. The engines' trims ask
 * first thing, where a removal may be made: with a segment half in the 2017 TV drops the rest of it. half: one is, and
 * may not wait (Engine.letPast): all there is goes, the parser between segments first */
export function dropsPast(sb: SourceBuffer | null, half?: boolean): boolean {
    var own = o > 0 && sb instanceof ScaledBuffer && !sb.updating ? sb.sb : null;
    var past = !!own && own.buffered.length > 0 && own.buffered.start(0) < o;
    if (past) {
        if (half) {
            own!.abort();
        }
        own!.remove(0, half ? own!.buffered.end(own!.buffered.length - 1) + 1 : o);
    }
    return past;
}

/** The most content frames per second this TV plays at each size while paced, for good (lines up to which it holds).
 * Measured on the 2017 TV with H.264 at 30 fps, its timeline rescaled, 2026-11-27, over seconds: 2160p kept up at 2x,
 * 1080p ~100 frames a second the most, 720p and below ~120, at 10x and 15x every size stood at ~4x (a ceiling of
 * frames presented at any size). Played on at that ceiling, the picture's clock dragged and then stood within a minute
 * (4x at 720p30 and 2x at 720p60, the sound falling 0.6-1 s behind first): these stay well under it, at three
 * quarters. VP9, most of YouTube's 4K, taken as H.264 until measured. Not engine.ts decodeLoad's pixels times frame
 * rate squared: at these rates the ceiling is frames per second as much as pixels, a 60 fps video above 1.5x takes its
 * 30 fps formats (480p and below, as YouTube has them) */
var PACED_FPS = [[720, 90], [1080, 75], [1440, 60], [Infinity, 50]];
/** A rate not known: taken as this (fps) */
var FPS_DEFAULT = 30;
/** Within this much over the ceiling still fits (a 29.97 fps video at 3x at 720p) */
var FPS_SLACK = 1.01;
/** The ceilings as this TV keeps to them in this run of the app: lowered by STRAIN each time a paced picture stood
 * with media buffered ahead (its decoder behind: strained) */
var strain = 1;
var STRAIN = 0.8;

/** A paced picture stood with media buffered ahead, its decoder behind: what fits is taken lower from now on (this run
 * of the app) */
export function strained(): void {
    strain *= STRAIN;
}

/** For tests: the ceilings as measured again */
export function forgetStrain(): void {
    strain = 1;
}

/** The most content frames a second a format plays at while paced, by its narrow side (an upright video's width) */
function ceiling(f: { height: number; width: number }): number {
    var lines = Math.min(f.height, f.width || f.height);
    var i = 0;
    while (lines > PACED_FPS[i][0]) {
        i++;
    }
    return PACED_FPS[i][1] * strain * FPS_SLACK;
}

/** Whether a video format plays at the pace in force (or at factor) without the decoder falling behind (always at
 * normal speed) */
export function paceFits(f: { height: number; width: number; fps: number }, factor?: number): boolean {
    var at = factor || s;
    return at === 1 || (f.fps || FPS_DEFAULT) * at <= ceiling(f);
}

/** Of videos (highest first), those that fit the pace in force or factor (paceFits); the lowest where none does (the
 * player plays a speed none fits at one that does: fittingPace) */
export function pacedVideos<T extends { height: number; width: number; fps: number }>(videos: T[], factor?: number): T[] {
    var at = factor || s;
    if (at === 1) {
        return videos;
    }
    var fit = videos.filter(function (f) { return paceFits(f, at); });
    return fit.length || !videos.length ? fit : [videos[videos.length - 1]];
}

/** The pace a video of these formats plays at for a speed: the speed where a format fits it, else the fastest of steps
 * below it that one fits (4x on a 720p30 video: 3x, its frame rate at 4x more than the TV keeps up with at any size);
 * 1 where none does */
export function fittingPace(videos: { height: number; width: number; fps: number }[], speed: number, steps: number[]): number {
    var fits = function (at: number): boolean { return videos.some(function (f) { return paceFits(f, at); }); };
    return speed <= 1 || fits(speed) ? speed : steps.reduce(function (most, at) { return at > most && at < speed && fits(at) ? at : most; }, 1);
}
