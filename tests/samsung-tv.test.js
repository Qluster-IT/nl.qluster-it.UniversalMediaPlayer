'use strict';

const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const Module = require('node:module');
const test = require('node:test');

class Remote extends EventEmitter {
    static OPEN = 1;
    static CLOSED = 3;
    constructor() {
        super();
        this.readyState = Remote.OPEN;
        this.sent = [];
        Remote.last = this;
        setImmediate(() => this.emit('message', JSON.stringify({event: 'ms.channel.connect', data: {token: 'issued'}})));
    }
    send(data, callback) {
        const message = JSON.parse(data);
        this.sent.push(message);
        callback();
        Remote.answer?.(this, message);
    }
    close() { this.readyState = Remote.CLOSED; }
    terminate() { this.close(); }
}

const resolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    return request === 'ws' ? 'samsung-ws-stub' : resolve.call(this, request, ...rest);
};
require.cache['samsung-ws-stub'] = {id: 'samsung-ws-stub', filename: 'samsung-ws-stub',
    loaded: true, exports: Remote};
let samsung;
try { samsung = require('../lib/samsung-tv'); }
finally { Module._resolveFilename = resolve; }
const flush = () => new Promise(setImmediate);

test('full Frame Off holds Power for three seconds on one connection', async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const off = samsung.powerOff('tv.test', 'token');
    await flush();
    assert.deepEqual(Remote.last.sent.map(message => message.params.Cmd), ['Press']);
    t.mock.timers.tick(2999);
    await flush();
    assert.equal(Remote.last.sent.length, 1);
    t.mock.timers.tick(1);
    await flush();
    assert.deepEqual(Remote.last.sent.map(message => [message.params.Cmd, message.params.DataOfCmd]),
        [['Press', 'KEY_POWER'], ['Release', 'KEY_POWER']]);
    t.mock.timers.tick(300);
    assert.equal(await off, 'issued');
});

test('a Frame closing during full Off is not sent a second power command', async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const off = samsung.powerOff('tv.test', 'token');
    await flush();
    Remote.last.close();
    t.mock.timers.tick(3000);
    await flush();
    t.mock.timers.tick(300);
    await off;
    assert.equal(Remote.last.sent.length, 1);
});

test('Art mode sends an explicit On once and requires confirmation', async t => {
    t.after(() => { Remote.answer = undefined; });
    Remote.answer = (socket, message) => {
        const request = JSON.parse(message.params.data);
        if (request.request === 'get_artmode_status') socket.emit('message', JSON.stringify({
            event: 'd2d_service_message', data: JSON.stringify({event: 'artmode_status', value: 'on', id: request.id})
        }));
    };
    assert.equal(await samsung.setArtMode('tv.test', 'token'), 'issued');
    assert.deepEqual(Remote.last.sent.map(message => JSON.parse(message.params.data).request),
        ['set_artmode_status', 'get_artmode_status']);
    assert.equal(JSON.parse(Remote.last.sent[0].params.data).value, 'on');
    Remote.answer = (socket, message) => {
        const request = JSON.parse(message.params.data);
        socket.emit('message', JSON.stringify({event: 'd2d_service_message',
            data: JSON.stringify({event: 'error', error_code: 42, request_id: request.id})}));
    };
    await assert.rejects(samsung.setArtMode('tv.test', 'token'), /rejected Art mode/);
});

test('an unanswered Art request fails without a power-toggle fallback', async t => {
    t.mock.timers.enable({apis: ['setTimeout']});
    const request = samsung.setArtMode('tv.test', 'token');
    const failed = assert.rejects(request, /did not confirm Art mode/);
    await flush();
    t.mock.timers.tick(5000);
    await failed;
    assert.equal(Remote.last.sent.length, 2);
    assert(Remote.last.sent.every(message => message.method === 'ms.channel.emit'));
});
