import { strict as assert } from 'assert';
import { validateScriptModule, ScriptModuleLoader } from '#/scripts/script-module.js';

const fn = () => {};
const valid = { up: fn, down: fn, run: fn };

{
    assert.equal(validateScriptModule(valid, 'ok'), valid);
    assert.equal(validateScriptModule({ run: fn, up: fn, down: fn }, 'ok2').up, fn);

    assert.throws(() => validateScriptModule(null, 'x'), /must be a module object/);
    assert.throws(() => validateScriptModule(undefined, 'x'), /must be a module object/);
    assert.throws(() => validateScriptModule({}, 'empty'), /must export exactly down, run, up \(got: none\)/);
    assert.throws(() => validateScriptModule({ up: fn, run: fn }, 'nodown'), /must export exactly/);
    assert.throws(() => validateScriptModule({ ...valid, extra: fn }, 'extra'), /got: down, extra, run, up/);
    assert.throws(() => validateScriptModule({ ...valid, default: fn }, 'dflt'), /must export exactly/);
    assert.throws(() => validateScriptModule({ up: fn, down: fn, run: 'yes' }, 'bad'), /export "run" must be a function/);
}

{
    // loader caches per URL and evicts failures for retry
    let imports = 0;
    let current = valid;
    const loader = new ScriptModuleLoader(async () => {
        imports++;
        return current;
    });

    const first = await loader.load('scripts/a.js', 'a');
    const second = await loader.load('scripts/a.js', 'a');
    assert.equal(first, valid);
    assert.equal(second, valid);
    assert.equal(imports, 1);

    current = { up: fn };
    await assert.rejects(loader.load('scripts/b.js', 'b'), /must export exactly/);
    assert.equal(imports, 2);

    current = valid;
    const retried = await loader.load('scripts/b.js', 'b');
    assert.equal(retried, valid);
    assert.equal(imports, 3);
}

{
    // import errors propagate and are not cached
    let imports = 0;
    const loader = new ScriptModuleLoader(async () => {
        imports++;
        throw new Error('network boom');
    });
    await assert.rejects(loader.load('scripts/c.js', 'c'), /network boom/);
    await assert.rejects(loader.load('scripts/c.js', 'c'), /network boom/);
    assert.equal(imports, 2);
}

console.log('All script-module tests passed!');
