// -----------------------------------------------------------------------------
// Scene action handlers (manifest `scene_actions`, Gladys 5.1+).
//
//   - trigger_user_event: trigger a user-defined event of XProtect by its name
//     (as the Smart Client does), so the rules of the system run: start a
//     recording, move a PTZ camera to a preset, raise an alarm, send an
//     e-mail… Off until the configuration allows it: a scene must not reach
//     the surveillance system by surprise.
// A failure throws an ActionFailure: the scene logs it and carries on.
// -----------------------------------------------------------------------------

export const SCENE_ACTIONS = {
  async trigger_user_event(hub, { fields = {} }) {
    await hub.triggerUserEvent(fields.event);
  },
};
