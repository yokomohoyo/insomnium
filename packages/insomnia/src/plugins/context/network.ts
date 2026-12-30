import { type ExtraRenderInfo, RENDER_PURPOSE_SEND } from '../../common/render';
import * as models from '../../models';
import type { Request } from '../../models/request';
import { fetchRequestData, responseTransform, sendCurlAndWriteTimeline, tryToInterpolateRequest, tryToTransformRequestWithPlugins } from '../../network/network';

// environmentId: the environment what asks is being sent with, as a request that
// reads another's response; else the active one
export function init(environmentId?: string) {
  return {
    network: {
      async sendRequest(req: Request, extraInfo?: ExtraRenderInfo) {
        const { request,
          environment,
          settings,
          clientCertificates,
          caCert,
          activeEnvironmentId } = await fetchRequestData(req._id);
        // (null when it's the active one anyway, or the base one with none active)
        const chosen = environmentId && environmentId !== environment._id ? environmentId : null;

        const renderResult = await tryToInterpolateRequest(request, chosen || environment._id, RENDER_PURPOSE_SEND, extraInfo);
        const renderedRequest = await tryToTransformRequestWithPlugins(renderResult);
        const response = await sendCurlAndWriteTimeline(
          renderedRequest,
          clientCertificates,
          caCert,
          settings,
        );
        const responsePatch = await responseTransform(response, chosen || activeEnvironmentId, renderedRequest, renderResult.context);
        return models.response.create(responsePatch, settings.maxHistoryResponses);
      },
    },
  };
}
