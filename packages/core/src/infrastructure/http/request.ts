import type { AgentOptions } from "node:https";
import { Agent as HttpsAgent } from "node:https";
import { checkServerIdentity } from "node:tls";
import axios from "axios";
import type { Agent as UndiciAgent, RequestInfo, RequestInit, Response } from "undici";
import { fetch } from "undici";

import {
  getAllTrustedCertificatesAsync,
  getTrustedCertificateHostnamesAsync,
} from "@homarr/core/infrastructure/certificates";
import { UndiciHttpAgent } from "@homarr/core/infrastructure/http";

import type { TrustedCertificateHostname } from "../certificates/hostnames";
import { withTimeoutAsync } from "./timeout";

const certificateAgentPromises = new Map<number | "default", Promise<UndiciHttpAgent>>();
let httpsAgentPromise: Promise<HttpsAgent> | undefined;

export const createCustomCheckServerIdentity = (
  trustedHostnames: TrustedCertificateHostname[],
): typeof checkServerIdentity => {
  return (hostname, peerCertificate) => {
    const matchingTrustedHostnames = trustedHostnames.filter(
      (cert) => cert.thumbprint === peerCertificate.fingerprint256,
    );

    // We trust the certificate if we have a matching hostname
    if (matchingTrustedHostnames.some((cert) => cert.hostname === hostname)) return undefined;

    return checkServerIdentity(hostname, peerCertificate);
  };
};

export const createCertificateAgentAsync = async (
  override?: {
    ca: string | string[];
    checkServerIdentity: typeof checkServerIdentity;
  },
  agentOptions?: Pick<UndiciAgent.Options, "bodyTimeout">,
) => {
  if (override) {
    return new UndiciHttpAgent({
      ...agentOptions,
      connect: override,
    });
  }

  const key = agentOptions?.bodyTimeout ?? "default";
  let promise = certificateAgentPromises.get(key);
  if (!promise) {
    promise = Promise.all([getAllTrustedCertificatesAsync(), getTrustedCertificateHostnamesAsync()]).then(
      ([ca, trustedHostnames]) =>
        new UndiciHttpAgent({
          ...agentOptions,
          connect: {
            ca,
            checkServerIdentity: createCustomCheckServerIdentity(trustedHostnames),
          },
        }),
    );
    certificateAgentPromises.set(key, promise);
    promise.catch(() => {
      if (certificateAgentPromises.get(key) === promise) certificateAgentPromises.delete(key);
    });
  }
  return promise;
};

export const createHttpsAgentAsync = async (override?: Pick<AgentOptions, "ca" | "checkServerIdentity">) => {
  if (override) {
    return new HttpsAgent({
      ca: await getAllTrustedCertificatesAsync(),
      checkServerIdentity: createCustomCheckServerIdentity(await getTrustedCertificateHostnamesAsync()),
      ...override,
      proxyEnv: process.env,
    });
  }

  let promise = httpsAgentPromise;
  if (!promise) {
    promise = Promise.all([getAllTrustedCertificatesAsync(), getTrustedCertificateHostnamesAsync()]).then(
      ([ca, trustedHostnames]) =>
        new HttpsAgent({
          ca,
          checkServerIdentity: createCustomCheckServerIdentity(trustedHostnames),
          proxyEnv: process.env,
        }),
    );
    httpsAgentPromise = promise;
  }
  try {
    return await promise;
  } catch (error) {
    if (httpsAgentPromise === promise) httpsAgentPromise = undefined;
    throw error;
  }
};

export const invalidateCertificateAgents = () => {
  for (const promise of certificateAgentPromises.values()) {
    promise.then((agent) => agent.close()).catch(() => undefined);
  }
  certificateAgentPromises.clear();

  const currentHttpsAgent = httpsAgentPromise;
  httpsAgentPromise = undefined;
  currentHttpsAgent?.then((agent) => agent.destroy()).catch(() => undefined);
};

export const createAxiosCertificateInstanceAsync = async (
  override?: Pick<AgentOptions, "ca" | "checkServerIdentity">,
) => {
  return axios.create({
    httpsAgent: await createHttpsAgentAsync(override),
  });
};

export const fetchWithTrustedCertificatesAsync = async (
  url: RequestInfo,
  options?: RequestInit & { timeout?: number; bodyTimeout?: number },
): Promise<Response> => {
  const agent = await createCertificateAgentAsync(
    undefined,
    options?.bodyTimeout !== undefined ? { bodyTimeout: options.bodyTimeout } : undefined,
  );
  if (options?.timeout) {
    const { bodyTimeout: _bodyTimeout, ...fetchOptions } = options;
    return await withTimeoutAsync(
      async (signal) =>
        fetch(url, {
          ...fetchOptions,
          signal,
          dispatcher: agent,
        }),
      options.timeout,
    );
  }

  const { bodyTimeout: _bodyTimeout, ...fetchOptions } = options ?? {};
  return fetch(url, {
    ...fetchOptions,
    dispatcher: agent,
  });
};
