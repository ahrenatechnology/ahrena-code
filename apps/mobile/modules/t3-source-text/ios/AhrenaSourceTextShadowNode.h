#pragma once

#include <react/renderer/components/AhrenaSourceTextSpec/EventEmitters.h>
#include <react/renderer/components/AhrenaSourceTextSpec/Props.h>
#include <react/renderer/components/view/ConcreteViewShadowNode.h>
#include <react/renderer/core/LayoutContext.h>
#include <react/renderer/core/ShadowNode.h>
#include <react/renderer/textlayoutmanager/TextLayoutManager.h>

namespace facebook::react {

extern const char AhrenaSourceTextComponentName[];

class AhrenaSourceTextStateReal final {
public:
  AttributedString attributedString;
};

class AhrenaSourceTextShadowNode final
    : public ConcreteViewShadowNode<AhrenaSourceTextComponentName,
                                    AhrenaSourceTextProps, AhrenaSourceTextEventEmitter,
                                    AhrenaSourceTextStateReal> {
public:
  using ConcreteViewShadowNode::ConcreteViewShadowNode;

  AhrenaSourceTextShadowNode(const ShadowNode &sourceShadowNode,
                         const ShadowNodeFragment &fragment);

  static ShadowNodeTraits BaseTraits() {
    auto traits = ConcreteViewShadowNode::BaseTraits();
    traits.set(ShadowNodeTraits::Trait::LeafYogaNode);
    traits.set(ShadowNodeTraits::Trait::MeasurableYogaNode);
    return traits;
  }

  void layout(LayoutContext layoutContext) override;

  Size
  measureContent(const LayoutContext &layoutContext,
                 const LayoutConstraints &layoutConstraints) const override;

private:
  mutable AttributedString _attributedString;
};
} // namespace facebook::react
