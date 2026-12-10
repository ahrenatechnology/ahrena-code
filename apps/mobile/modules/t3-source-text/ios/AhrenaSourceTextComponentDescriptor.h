#pragma once

#include "AhrenaSourceTextShadowNode.h"

#include <react/renderer/componentregistry/ComponentDescriptorProviderRegistry.h>
#include <react/renderer/core/ConcreteComponentDescriptor.h>

namespace facebook::react {
using AhrenaSourceTextComponentDescriptor =
    ConcreteComponentDescriptor<AhrenaSourceTextShadowNode>;

void AhrenaSourceTextSpec_registerComponentDescriptorsFromCodegen(
    std::shared_ptr<const ComponentDescriptorProviderRegistry> registry);
} // namespace facebook::react
