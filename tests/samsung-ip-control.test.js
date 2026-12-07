'use strict';

const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const https = require('node:https');
const test = require('node:test');
const samsungIp = require('../lib/samsung-ip-control');

function mockRequests(t, replies, fingerprint = 'AA:BB') {
    const original = https.request;
    const sent = [];
    https.request = (options, callback) => {
        assert.equal(options.headers.Accept, 'application/json');
        assert.equal(options.headers['Content-Type'], 'application/json');
        const req = new EventEmitter();
        req.setTimeout = () => req;
        req.destroy = error => req.emit('error', error);
        req.end = body => {
            sent.push(JSON.parse(body));
            const response = new EventEmitter();
            response.statusCode = 200;
            response.setEncoding = () => {};
            callback(response);
            process.nextTick(() => {
                response.emit('data', JSON.stringify(replies.shift()));
                response.emit('end');
            });
        };
        process.nextTick(() => {
            const socket = new EventEmitter();
            socket.getPeerCertificate = () => ({fingerprint256: fingerprint});
            req.emit('socket', socket);
            socket.emit('secureConnect');
        });
        return req;
    };
    t.after(() => { https.request = original; });
    return sent;
}

test('IP Control pairs and confirms an exact HDMI selection', async t => {
    const sent = mockRequests(t, [
        {result: {AccessToken: 'token'}},
        {result: {}},
        {result: {inputSource: 'HDMI2'}}
    ]);
    const credentials = await samsungIp.pair('tv.local');
    assert.deepEqual(credentials, {token: 'token', fingerprint: 'AA:BB'});
    await samsungIp.select('tv.local', credentials, 'HDMI2');
    assert.deepEqual(sent.map(entry => [entry.method, entry.params?.inputSource]), [
        ['createAccessToken', undefined], ['inputSourceControl', 'HDMI2'], ['inputSourceControl', undefined]
    ]);
});

test('IP Control never sends credentials to a changed TV certificate', async t => {
    const sent = mockRequests(t, [], 'CC:DD');
    await assert.rejects(samsungIp.select('tv.local', {token: 'token', fingerprint: 'AA:BB'}, 'HDMI1'),
        /certificate changed/);
    assert.deepEqual(sent, []);
});

test('IP Control does not replay a rejected write or accept malformed readback', async t => {
    const sent = mockRequests(t, [
        {error: {code: 401}},
        {result: {}},
        {result: {}}
    ]);
    const credentials = {token: 'token', fingerprint: 'AA:BB'};
    await assert.rejects(samsungIp.select('tv.local', credentials, 'HDMI1'), /code 401/);
    assert.equal(sent.length, 1);
    await assert.rejects(samsungIp.select('tv.local', credentials, 'HDMI1'), /did not report its input/);
    assert.equal(sent.length, 3);
    await assert.rejects(samsungIp.select('tv.local', {token: 'token'}, 'HDMI1'), /credentials are invalid/);
    assert.equal(sent.length, 3);
});
