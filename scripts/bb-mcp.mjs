// 실행 중인 Blockbench 의 MCP 서버(Blockbench MCP 플러그인)에 도구 호출을 보내는 작은 클라이언트.
// 플러그인을 다시 불러오거나 Blockbench 안에서 코드를 돌려 동작을 확인할 때 쓴다.
//
// 사용법:
//   node scripts/bb-mcp.mjs <도구 이름> '<JSON 인자>'
//   node scripts/bb-mcp.mjs <도구 이름> @args.json
//   node scripts/bb-mcp.mjs eval <파일.js>     파일 내용을 risky_eval 의 code 로 보낸다
//
// risky_eval 주의: 코드는 "식"으로 평가된다 (return 대신 즉시 실행 함수를 쓴다).
// 'console.' 과 주석(// /* */)은 거부된다. 경로는 역슬래시 대신 / 를 쓴다.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ENDPOINT = process.env.BB_MCP_URL || 'http://127.0.0.1:3000/bb-mcp';
const SESSION_FILE = join(tmpdir(), 'bb-mcp-session');

async function post(body, sessionId) {
	const headers = {
		'Content-Type': 'application/json',
		Accept: 'application/json, text/event-stream',
		'mcp-protocol-version': '2025-06-18',
	};
	if (sessionId) headers['mcp-session-id'] = sessionId;
	const res = await fetch(ENDPOINT, { method: 'POST', headers, body: JSON.stringify(body) });
	return { res, text: await res.text() };
}

function parse(text) {
	const trimmed = (text || '').trim();
	if (!trimmed) return null;
	if (trimmed.startsWith('{')) return JSON.parse(trimmed);
	const data = trimmed.split('\n').filter((line) => line.startsWith('data:'));
	return data.length ? JSON.parse(data[data.length - 1].slice(5)) : null;
}

async function getSession() {
	if (existsSync(SESSION_FILE)) {
		const id = readFileSync(SESSION_FILE, 'utf8').trim();
		const probe = await post({ jsonrpc: '2.0', id: 0, method: 'tools/list' }, id);
		if (probe.res.ok) return id;
	}
	const init = await post({
		jsonrpc: '2.0',
		id: 1,
		method: 'initialize',
		params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bb-mcp-cli', version: '1.0' } },
	});
	const id = init.res.headers.get('mcp-session-id');
	await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, id);
	writeFileSync(SESSION_FILE, id);
	return id;
}

const [tool, arg] = process.argv.slice(2);
if (!tool) {
	console.error('Usage: node scripts/bb-mcp.mjs <tool name|eval> [args]');
	process.exit(1);
}
let args = {};
if (tool === 'eval') args = { code: readFileSync(arg, 'utf8') };
else if (arg) args = arg.startsWith('@') ? JSON.parse(readFileSync(arg.slice(1), 'utf8')) : JSON.parse(arg);

const sessionId = await getSession();
const { text } = await post(
	{ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tool === 'eval' ? 'risky_eval' : tool, arguments: args } },
	sessionId,
);
const message = parse(text);
if (!message) {
	console.log(text);
	process.exit(1);
}
if (message.error) {
	console.log('ERROR', JSON.stringify(message.error));
	process.exit(1);
}
for (const item of message.result.content || []) {
	if (item.type === 'text') console.log(item.text);
	else if (item.type === 'image') {
		const out = join(tmpdir(), `bb-shot-${Date.now()}.${item.mimeType?.split('/')[1] || 'png'}`);
		writeFileSync(out, Buffer.from(item.data, 'base64'));
		console.log('IMAGE', out);
	} else console.log(JSON.stringify(item).slice(0, 500));
}
process.exitCode = message.result.isError ? 2 : 0;
