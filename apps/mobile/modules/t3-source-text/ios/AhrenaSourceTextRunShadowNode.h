#pragma once

#include <react/renderer/components/AhrenaSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/AhrenaSourceTextSpec/Props.h>
#include <react/renderer/components/AhrenaSourceTextSpec/States.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>

namespace facebook::react {
extern const char AhrenaSourceTextRunComponentName[];

using AhrenaSourceTextRunShadowNode =
    ConcreteViewShadowNode<AhrenaSourceTextRunComponentName, AhrenaSourceTextRunProps,
                           AhrenaSourceTextRunEventEmitter, AhrenaSourceTextRunState>;
} // namespace facebook::react
