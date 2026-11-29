import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { dawOfDisplayName, parseRegQuery, registeredPrograms, UNINSTALL_ROOTS } from '../src/dawRegistry.ts';

// reg.exe's output as this machine gave it (2026-11-29), Cubase put on D: as a user may choose.
const LIST = `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\REAPER
    DisplayName    REG_SZ    REAPER (x64)

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A4FCD237-03EB-45EC-823D-DA97A4F37CA4}
    DisplayName    REG_SZ    Steinberg Cubase 16

HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Git_is1
    DisplayName    REG_SZ    Git

End of search: 3 match(es) found.
`;
const KEYS: Record<string, string> = {
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\REAPER': `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\REAPER
    DisplayName    REG_SZ    REAPER (x64)
    UninstallString    REG_SZ    "E:\\Audio\\REAPER (x64)\\Uninstall.exe"
    DisplayIcon    REG_SZ    E:\\Audio\\REAPER (x64)\\reaper.exe,0
`,
    'HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A4FCD237-03EB-45EC-823D-DA97A4F37CA4}': `
HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{A4FCD237-03EB-45EC-823D-DA97A4F37CA4}
    Comments    REG_SZ    Steinberg Cubase 16.0.5
    InstallLocation    REG_SZ    D:\\DAW\\Cubase 16\\
    DisplayName    REG_SZ    Steinberg Cubase 16
`,
};

describe('the DAWs Windows says are installed, wherever they were put', () => {
    it('reads reg.exe\'s output', () => {
        const keys = parseRegQuery(KEYS['HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\REAPER']);
        assert.equal([...keys.values()][0].DisplayIcon, 'E:\\Audio\\REAPER (x64)\\reaper.exe,0');
    });
    it('knows the DAWs by their installers\' names', () => {
        assert.equal(dawOfDisplayName('REAPER (x64)'), 'reaper');
        assert.equal(dawOfDisplayName('Steinberg Cubase 16'), 'cubase');
        assert.equal(dawOfDisplayName('Cubase LE AI Elements 13'), 'cubase');
        assert.equal(dawOfDisplayName('Steinberg Activation Manager'), null);
        assert.equal(dawOfDisplayName('Git'), null);
    });
    it('finds each program: REAPER by its icon, Cubase\'s in its folder', async () => {
        const asked: string[][] = [];
        const run = async (args: string[]) => {
            asked.push(args);
            return args[1] === UNINSTALL_ROOTS[0] ? LIST : (KEYS[args[1]] ?? '');
        };
        const list = async (dir: string) => (dir === 'D:\\DAW\\Cubase 16\\' ? ['Cubase 16.exe', 'Components', 'Cubase 16 Uninstall.dat'] : []);
        assert.deepEqual(await registeredPrograms('win32', run, list), {
            reaper: ['E:\\Audio\\REAPER (x64)\\reaper.exe'], cubase: ['D:\\DAW\\Cubase 16\\Cubase 16.exe'],
        });
        assert.equal(asked.filter(a => a.includes('/v')).length, UNINSTALL_ROOTS.length, 'each root asked once for the names');
        assert.deepEqual(await registeredPrograms('darwin', run, list), { reaper: [], cubase: [] });
    });
});
