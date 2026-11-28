// The wire between the extension and the plugins (docs/DESIGN.md §2): frames of a 4-byte little-endian
// length and that many bytes of UTF-8 JSON, one object with a `type`.

export const PROTOCOL = 1;
/** A frame larger than this ends the connection: no part of a song comes near it. */
export const MAX_FRAME = 64 * 1024 * 1024;

export type Message = { type: string; [key: string]: unknown };

export function encode(message: Message): Buffer {
    const body = Buffer.from(JSON.stringify(message), 'utf8');
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    return Buffer.concat([head, body]);
}

/** Cuts the bytes as they come into whole messages; a frame may arrive in pieces, or several at once. */
export class Decoder {
    private pending = Buffer.alloc(0);

    /** The messages the bytes complete; throws on a frame too large or one that is not a JSON object with a type. */
    push(chunk: Buffer): Message[] {
        this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
        const out: Message[] = [];
        while (this.pending.length >= 4) {
            const length = this.pending.readUInt32LE(0);
            if (length > MAX_FRAME) { throw new Error(`a frame of ${length} bytes (the most is ${MAX_FRAME})`); }
            if (this.pending.length < 4 + length) { break; }
            const body = this.pending.subarray(4, 4 + length).toString('utf8');
            this.pending = this.pending.subarray(4 + length);
            const value: unknown = JSON.parse(body);
            if (typeof value !== 'object' || value === null || Array.isArray(value) || typeof (value as Message).type !== 'string') {
                throw new Error('a frame that is not a JSON object with a type');
            }
            out.push(value as Message);
        }
        return out;
    }
}
