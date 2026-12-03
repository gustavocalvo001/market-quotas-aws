import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { HTTP_TIMEOUT_MS } from './http.ts';

export interface Config {
  supabaseUrl: string;
  supabaseKey: string;
}

const ssm = new SSMClient({ maxAttempts: 2 });
let cached: Promise<Config> | undefined;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Variável de ambiente ausente: ${name}`);
  return value;
}

async function readParameter(name: string, abortSignal: AbortSignal): Promise<string> {
  const output = await ssm.send(
    new GetParameterCommand({ Name: name, WithDecryption: true }),
    { abortSignal },
  );
  const value = output.Parameter?.Value?.trim();
  if (!value) throw new Error(`Parâmetro SSM vazio: ${name}`);
  return value;
}

async function loadConfig(): Promise<Config> {
  const signal = AbortSignal.timeout(HTTP_TIMEOUT_MS);
  const [supabaseUrl, supabaseKey] = await Promise.all([
    readParameter(requiredEnv('SUPABASE_URL_PARAM'), signal),
    readParameter(requiredEnv('SUPABASE_KEY_PARAM'), signal),
  ]);
  return { supabaseUrl: supabaseUrl.replace(/\/+$/, ''), supabaseKey };
}

/** Lê o SSM uma vez por ambiente de execução. Uma falha não fica em cache. */
export function getConfig(): Promise<Config> {
  cached ??= loadConfig().catch((error: unknown) => {
    cached = undefined;
    throw error;
  });
  return cached;
}

let cachedToken: Promise<string> | undefined;

/**
 * Token da AwesomeAPI. Fica fora de getConfig para que uma falha aqui
 * derrube só a fonte USD, e não a execução inteira.
 */
export function getAwesomeApiToken(): Promise<string> {
  cachedToken ??= (async () =>
    readParameter(requiredEnv('AWESOMEAPI_TOKEN_PARAM'), AbortSignal.timeout(HTTP_TIMEOUT_MS)))().catch(
    (error: unknown) => {
      cachedToken = undefined;
      throw error;
    },
  );
  return cachedToken;
}
