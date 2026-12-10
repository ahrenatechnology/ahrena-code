#pragma once

#include "AhrenaSourceTextRunShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using AhrenaSourceTextRunComponentDescriptor =
    ConcreteComponentDescriptor<AhrenaSourceTextRunShadowNode>;

void AhrenaSourceTextRunSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
