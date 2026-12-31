import https from './https.cjs';
export * from 'node:https';
export const { Agent, globalAgent, request, get } = https;
export default https;
