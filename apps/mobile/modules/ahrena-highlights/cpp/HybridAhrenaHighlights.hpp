#pragma once

#include "HybridAhrenaHighlightsSpec.hpp"

namespace margelo::nitro::ahrenahighlights {

class HybridAhrenaHighlights : public HybridAhrenaHighlightsSpec {
public:
  HybridAhrenaHighlights() : HybridObject(TAG) {}

  std::optional<std::shared_ptr<ArrayBuffer>> tokenize(SourceText source,
                                                       double language) override;
};

} // namespace margelo::nitro::ahrenahighlights
