'use strict';

const https = require('node:https');
const {setTimeout: delay} = require('node:timers/promises');

function request(host, method, params, fingerprint, timeout) {
    const body = JSON.stringify({jsonrpc: '2.0', id: '1', method, ...(params ? {params} : {})});
    return new Promise((resolve, reject) => {
        const req = https.request({
            hostname: host, port: 1516, path: '/', method: 'POST', rejectUnauthorized: false,
            agent: false, headers: {'Accept': 'application/json', 'Content-Type': 'application/json',
                'Content-Length': Buffer.byteLength(body)}
        }, response => {
            let data = '';
            response.setEncoding('utf8');
            response.on('data', chunk => {
                data += chunk;
                if (data.length > 65536) req.destroy(new Error('Samsung IP Control response is too large.'));
            });
            response.on('error', reject);
            response.on('end', () => {
                try {
                    if (response.statusCode !== 200) throw new Error(`Samsung IP Control returned HTTP ${response.statusCode}.`);
                    const reply = JSON.parse(data);
                    if (reply.id != null && String(reply.id) !== '1') throw new Error('Samsung IP Control response ID does not match.');
                    const error = reply.error || (reply.code && !reply.result ? reply : null);
                    if (error) throw new Error(`Samsung IP Control ${method} failed (code ${error.code}).`);
                    if (!reply.result || typeof reply.result !== 'object') throw new Error('Invalid Samsung IP Control response.');
                    resolve({result: reply.result, fingerprint: req.tvFingerprint});
                } catch (error) { reject(error); }
            });
        });
        req.setTimeout(timeout, () => req.destroy(new Error(`Samsung IP Control ${method} timed out.`)));
        req.on('socket', socket => socket.once('secureConnect', () => {
            const actual = socket.getPeerCertificate().fingerprint256;
            if (!actual || (fingerprint && actual !== fingerprint)) {
                req.destroy(new Error('Samsung IP Control certificate changed.'));
                return;
            }
            req.tvFingerprint = actual;
            req.end(body);
        }));
        req.on('error', reject);
    });
}

async function pair(host) {
    const {result, fingerprint} = await request(host, 'createAccessToken', null, null, 35000);
    if (typeof result.AccessToken !== 'string' || !result.AccessToken) {
        throw new Error('Samsung IP Control pairing was not approved.');
    }
    return {token: result.AccessToken, fingerprint};
}

async function select(host, credentials, input) {
    if (typeof credentials?.token !== 'string' || !credentials.token ||
        typeof credentials.fingerprint !== 'string' || !credentials.fingerprint) {
        throw new Error('Samsung IP Control credentials are invalid.');
    }
    const params = {AccessToken: credentials.token};
    await request(host, 'inputSourceControl', {...params, inputSource: input}, credentials.fingerprint, 5000);
    for (let attempt = 0; attempt < 10; attempt++) {
        const {result} = await request(host, 'inputSourceControl', params, credentials.fingerprint, 5000);
        if (typeof result.inputSource !== 'string' || !result.inputSource) throw new Error('Samsung TV did not report its input.');
        if (result.inputSource.toUpperCase() === input) return;
        if (attempt < 9) await delay(500);
    }
    throw new Error('Samsung TV did not confirm the requested input.');
}

module.exports = {pair, select};
