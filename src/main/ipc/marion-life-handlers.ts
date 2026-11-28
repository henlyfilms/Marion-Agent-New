import { runCauseEffect } from "../../backend/effect-boundary";
import type { MarionLifeService } from "../marion-life-service";
import { handler, type IpcGroupHandlers, payloadHandler } from "./define-ipc-group";
import { parseAddComposioServer, parseSetMarionLifeKey, parseSetMarionLifeOptions } from "./marion-life-inputs";

export function marionLifeIpcHandlers(marionLife: MarionLifeService): Pick<IpcGroupHandlers, "marionLife"> {
  return {
    marionLife: {
      get: handler(() => marionLife.state()),
      setKey: payloadHandler(parseSetMarionLifeKey, ({ key }) => runCauseEffect(marionLife.setKey(key))),
      setOptions: payloadHandler(parseSetMarionLifeOptions, (input) => runCauseEffect(marionLife.setOptions(input))),
      test: handler(() => runCauseEffect(marionLife.test())),
      syncNow: handler(() => runCauseEffect(marionLife.syncNow())),
      addComposio: payloadHandler(parseAddComposioServer, (input) => runCauseEffect(marionLife.addComposio(input))),
    },
  };
}
