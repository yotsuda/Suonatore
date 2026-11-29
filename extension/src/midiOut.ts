// MIDI to a port by its name (Windows: winmm), for Cubase's MIDI Remote (cubaseBridge.ts): Node has no MIDI, so a
// helper PowerShell keeps the port open and sends what it is given, a line of hex bytes each — a SysEx (F0 … F7) or a
// short message. Started at the first message; a port not there is said once (and opened at a later message once it is).

import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const HELPER = String.raw`param([string]$Port)
Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
namespace SuonatoreMidi {
public static class Out {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CAPS { public ushort wMid, wPid; public uint vDriverVersion;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szPname;
        public ushort wTechnology, wVoices, wNotes, wChannelMask; public uint dwSupport; }
    [StructLayout(LayoutKind.Sequential)]
    public struct HDR { public IntPtr lpData; public uint dwBufferLength, dwBytesRecorded; public IntPtr dwUser; public uint dwFlags;
        public IntPtr lpNext; public IntPtr reserved; public uint dwOffset;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public IntPtr[] dwReserved; }
    [DllImport("winmm.dll")] static extern uint midiOutGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] static extern uint midiOutGetDevCaps(UIntPtr id, out CAPS caps, uint size);
    [DllImport("winmm.dll")] static extern uint midiOutOpen(out IntPtr h, uint id, IntPtr cb, IntPtr inst, uint flags);
    [DllImport("winmm.dll")] static extern uint midiOutShortMsg(IntPtr h, uint msg);
    [DllImport("winmm.dll")] static extern uint midiOutPrepareHeader(IntPtr h, IntPtr hdr, uint size);
    [DllImport("winmm.dll")] static extern uint midiOutUnprepareHeader(IntPtr h, IntPtr hdr, uint size);
    [DllImport("winmm.dll")] static extern uint midiOutLongMsg(IntPtr h, IntPtr hdr, uint size);
    static IntPtr handle = IntPtr.Zero;
    static string wanted = "";
    public static string Open(string like) {
        wanted = like;
        var n = midiOutGetNumDevs();
        for (uint i = 0; i < n; i++) {
            CAPS c; midiOutGetDevCaps((UIntPtr)i, out c, (uint)Marshal.SizeOf(typeof(CAPS)));
            if (c.szPname.IndexOf(like, StringComparison.OrdinalIgnoreCase) >= 0) {
                var r = midiOutOpen(out handle, i, IntPtr.Zero, IntPtr.Zero, 0);
                return r == 0 ? "open " + c.szPname : "error opening " + c.szPname + ": " + r;
            }
        }
        return "error: no MIDI output like " + like;
    }
    public static string Send(byte[] b) {
        if (handle == IntPtr.Zero) { var o = Open(wanted); if (handle == IntPtr.Zero) return o; }   // (the port made since)
        if (b.Length > 0 && b[0] == 0xF0) {
            var buf = Marshal.AllocHGlobal(b.Length); Marshal.Copy(b, 0, buf, b.Length);
            var hdr = new HDR { lpData = buf, dwBufferLength = (uint)b.Length, dwBytesRecorded = (uint)b.Length, dwReserved = new IntPtr[8] };
            int size = Marshal.SizeOf(typeof(HDR)); var p = Marshal.AllocHGlobal(size); Marshal.StructureToPtr(hdr, p, false);
            try {
                midiOutPrepareHeader(handle, p, (uint)size);
                var r = midiOutLongMsg(handle, p, (uint)size);
                for (int i = 0; i < 50; i++) { if (midiOutUnprepareHeader(handle, p, (uint)size) == 0) break; System.Threading.Thread.Sleep(2); }
                return r == 0 ? "ok" : "error: " + r;
            } finally { Marshal.FreeHGlobal(p); Marshal.FreeHGlobal(buf); }
        }
        uint m = 0; for (int i = 0; i < b.Length && i < 3; i++) m |= (uint)b[i] << (8 * i);
        return midiOutShortMsg(handle, m) == 0 ? "ok" : "error sending";
    }
}
}
"@
[Console]::Out.WriteLine([SuonatoreMidi.Out]::Open($Port))
while ($null -ne ($line = [Console]::In.ReadLine())) {
    if ($line.Trim() -eq '') { continue }
    $bytes = [byte[]]($line.Trim().Split(' ') | ForEach-Object { [Convert]::ToByte($_, 16) })
    $r = [SuonatoreMidi.Out]::Send($bytes)
    if ($r -ne 'ok') { [Console]::Out.WriteLine($r) }
}
`;

/** The hex line the helper takes for a message. */
export function hexLine(bytes: readonly number[]): string {
    return bytes.map(b => (b & 0xff).toString(16).padStart(2, '0')).join(' ');
}

export class MidiOut {
    private proc: ChildProcess | undefined;
    private said = '';
    private readonly storage: string;
    private readonly port: () => string;
    private readonly log: (text: string) => void;

    private readonly missing: (port: string) => void;

    /** `missing`: told once when the port is not there (it is tried again at each message). */
    constructor(storage: string, port: () => string, log: (text: string) => void, missing: (port: string) => void = () => undefined) {
        this.storage = storage;
        this.port = port;
        this.log = log;
        this.missing = missing;
    }

    send(...messages: number[][]): void {
        if (process.platform !== 'win32') { this.say('MIDI to Cubase: Windows alone for now'); return; }
        const p = this.start();
        for (const m of messages) { p.stdin?.write(hexLine(m) + '\n'); }
    }

    dispose(): void {
        this.proc?.stdin?.end();
        this.proc?.kill();
        this.proc = undefined;
    }

    private start(): ChildProcess {
        if (this.proc && this.proc.exitCode === null) { return this.proc; }
        fs.mkdirSync(this.storage, { recursive: true });
        const file = path.join(this.storage, 'midi-out.ps1');
        if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== HELPER) { fs.writeFileSync(file, HELPER, 'utf8'); }
        const p = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', file, '-Port', this.port()],
            { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
        p.stdout?.setEncoding('utf8');
        p.stdout?.on('data', (text: string) => { for (const line of text.split(/\r?\n/)) { if (line.trim()) { this.say(`MIDI to Cubase: ${line.trim()}`); } } });
        p.on('error', e => this.say(`MIDI to Cubase: the helper did not start — ${e.message}`));
        this.proc = p;
        return p;
    }

    private say(text: string): void {
        if (text === this.said) { return; }
        if (text.includes('error: no MIDI output like')) { this.missing(this.port()); }
        this.said = text;
        this.log(text);
    }
}
