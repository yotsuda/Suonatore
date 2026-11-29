import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import { isPath } from '../src/guideCore.ts';

describe('the paths the steps\' panel puts a Copy button beside', () => {
    it('takes a file\'s full path, on Windows, macOS, Linux or a share', () => {
        assert.ok(isPath('C:\\Users\\u\\AppData\\Roaming\\Code\\User\\globalStorage\\yotsuda.suonatore\\cubase\\book.dawproject'));
        assert.ok(isPath('c:/x/book.tempo.smt'));
        assert.ok(isPath('/Users/u/Library/x/book.tempo.mid'));
        assert.ok(isPath('\\\\server\\share\\book.mid'));
    });
    it('leaves other code alone', () => {
        assert.ok(!isPath('Melody'));
        assert.ok(!isPath('melody (voice)'));
        assert.ok(!isPath('C:\\folder'));
        assert.ok(!isPath('File > Import'));
    });
});
