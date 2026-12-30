import fs from 'fs';

import { RENDER_PURPOSE_SEND } from '../common/render';
import { testUserGuard } from '../common/test-users';
import * as models from '../models';
import type { Request } from '../models/request';
import { runPreRequestScript } from '../scripting/request-scripts';
import { LoadCounter, type LoadSample, type LoadSummary, summarizeLoad, TimelineRecorder } from './load-stats';
import {
  cancelCurlAndWriteTimeline,
  fetchRequestData,
  sendCurlAndWriteTimeline,
  transformedResponse,
  tryToInterpolateRequest,
  tryToTransformRequestWithPlugins,
} from './network';
import { notRunnable, type RunnableRequest, sleep, Stopped, untilStopped } from './runner';

// A load test: virtual users, each sending the requests in order, again and
// again, until the time is up. Every send is a real one (render, scripts,
// plugins, libcurl, assertions), but nothing of it is kept: no response
// history, no body or timeline files, so a long test doesn't fill the disk.

export const MAX_VIRTUAL_USERS = 100;
export const MAX_DURATION_MS = 60 * 60 * 1000;
// the samples kept for the percentiles; a longer test counts on with these
const MAX_SAMPLES = 200_000;
// those the numbers shown while it runs are worked out from
const PROGRESS_SAMPLES = 10_000;

interface LoadOptions {
  // a sub environment's id; the workspace's active one when left out
  environmentId?: string;
  virtualUsers: number;
  durationMs: number;
  // the users start one after another over this long
  rampUpMs?: number;
  // each user waits this long after each request
  thinkTimeMs?: number;
  signal?: AbortSignal;
  // the numbers so far, about every second
  onProgress?: (summary: LoadSummary) => void;
}

type RequestData = Awaited<ReturnType<typeof fetchRequestData>>;

async function loadSend(request: Request, data: RequestData, environmentId: string, iteration: number, prompts: Map<string, Promise<string>>, checkUser: Awaited<ReturnType<typeof testUserGuard>>, signal?: AbortSignal): Promise<LoadSample> {
  const started = Date.now();
  const files: string[] = [];
  try {
    const scripted = await runPreRequestScript(request, { environmentId, iteration });
    const renderResult = await tryToInterpolateRequest(scripted.request, environmentId, RENDER_PURPOSE_SEND, [{ name: 'prompts', value: prompts }], scripted.variables);
    checkUser(renderResult.request);
    const rendered = await tryToTransformRequestWithPlugins(renderResult);
    if (signal?.aborted) {
      throw new Stopped();
    }
    const response = await sendCurlAndWriteTimeline(rendered, data.clientCertificates, data.caCert, data.settings, signal);
    files.push(response.timelinePath, ('bodyPath' in response && response.bodyPath) || '');
    const checked = await transformedResponse(response, environmentId, rendered, renderResult.context, { preRequestLogs: scripted.logs, iteration });
    files.push(checked.bodyPath || '');
    const statusCode = checked.error ? undefined : checked.statusCode;
    // a request that checks its own status (a 404 test) is judged by that
    const checksStatus = (request.assertions || []).some(assertion => !assertion.disabled && assertion.source === 'status');
    return {
      requestId: request._id,
      name: request.name,
      elapsed: checked.error ? Date.now() - started : checked.elapsedTime,
      ok: !checked.error && (checksStatus || (statusCode ?? 0) < 400) && (checked.assertionResults || []).every(result => result.passed),
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(checked.error ? { error: checked.error } : {}),
      ...(!checked.error && checked.timings ? { timings: checked.timings } : {}),
      ...(!checked.error && checked.bytesRead !== undefined ? { bytes: checked.bytesRead } : {}),
    };
  } catch (err) {
    // a render error, or a send the request policy refused
    return { requestId: request._id, name: request.name, elapsed: Date.now() - started, ok: false, error: (err as Error).message };
  } finally {
    await Promise.all([...new Set(files)].filter(Boolean).map(file => fs.promises.rm(file, { force: true }).catch(() => undefined)));
  }
}

export async function runLoadTest(requests: RunnableRequest[], options: LoadOptions): Promise<LoadSummary> {
  const { virtualUsers, durationMs, rampUpMs = 0, thinkTimeMs = 0, signal, onProgress } = options;
  if (!requests.length) {
    throw new Error('There are no requests to load test');
  }
  const stream = requests.find(({ request }) => notRunnable(request));
  if (stream) {
    throw new Error(`${stream.request.name} is an event stream: event streams aren't supported by the load test`);
  }
  if (!Number.isInteger(virtualUsers) || virtualUsers < 1 || virtualUsers > MAX_VIRTUAL_USERS) {
    throw new Error(`Virtual users must be a whole number from 1 to ${MAX_VIRTUAL_USERS}`);
  }
  if (!(durationMs >= 1000 && durationMs <= MAX_DURATION_MS)) {
    throw new Error(`The duration must be from 1 second to ${MAX_DURATION_MS / 60_000} minutes`);
  }

  // what each send needs that doesn't change during the test, and the cookie
  // jar the users' first sends would otherwise all try to create
  const data = new Map<string, RequestData>();
  const checkUsers = new Map<string, Awaited<ReturnType<typeof testUserGuard>>>();
  for (const { request } of requests) {
    data.set(request._id, await fetchRequestData(request._id));
    const { workspace, environment } = data.get(request._id)!;
    const environmentId = options.environmentId ?? environment._id;
    await models.cookieJar.getForSending(workspace._id, environmentId);
    checkUsers.set(request._id, await testUserGuard(workspace._id, environmentId));
  }
  // each collection's own: its values mustn't go to another's API
  const environmentOf = (requestId: string) => options.environmentId ?? data.get(requestId)!.environment._id;

  const started = Date.now();
  const ends = started + durationMs;
  const samples: LoadSample[] = [];
  const timeline = new TimelineRecorder();
  // the users that have started and not finished
  let active = 0;
  const counter = new LoadCounter();
  const record = (sample: LoadSample) => {
    counter.record(sample);
    timeline.record(Date.now() - started, sample, active);
    // past the cap, each new sample replaces a random one, so the percentiles stay fair
    if (samples.length < MAX_SAMPLES) {
      samples.push(sample);
    } else {
      const index = Math.floor(Math.random() * counter.sent);
      if (index < MAX_SAMPLES) {
        samples[index] = sample;
      }
    }
  };
  const isOver = () => Date.now() >= ends || !!signal?.aborted;
  // (while it runs, from some of them: working out all of a long test's takes a while)
  const summary = (most = MAX_SAMPLES) => {
    const step = Math.ceil(samples.length / most) || 1;
    const used = step > 1 ? samples.filter((_, index) => index % step === 0) : samples;
    return counter.complete(summarizeLoad(used, { virtualUsers, durationMs: Math.min(Date.now(), ends) - started, stopped: !!signal?.aborted && Date.now() < ends, timeline: timeline.points() }));
  };

  // what a prompt tag was answered: asked once, not for every send
  const prompts = new Map<string, Promise<string>>();
  const user = async (index: number) => {
    await sleep((rampUpMs * index) / virtualUsers, signal);
    if (isOver()) {
      return;
    }
    active++;
    try {
      for (let iteration = 1; !isOver(); iteration++) {
        for (const { request } of requests) {
          if (isOver()) {
            return;
          }
          try {
            // Stop doesn't wait for the answer (nor for a prompt's)
            record(await untilStopped(
              loadSend(request, data.get(request._id)!, environmentOf(request._id), iteration, prompts, checkUsers.get(request._id)!, signal),
              signal,
              () => cancelCurlAndWriteTimeline(request._id),
            ));
          } catch (err) {
            if (err instanceof Stopped) {
              return;
            }
            throw err;
          }
          await sleep(thinkTimeMs, signal);
        }
      }
    } finally {
      active--;
    }
  };

  const progress = onProgress ? setInterval(() => onProgress(summary(PROGRESS_SAMPLES)), 1000) : undefined;
  try {
    await Promise.all(Array.from({ length: virtualUsers }, (_, index) => user(index)));
  } finally {
    clearInterval(progress);
  }
  return summary();
}
