#pragma once

#include <AhrenaHighlights/HybridAhrenaHighlightsSpec.hpp>

namespace margelo::nitro::app::ahrenahighlights {

class HybridAhrenaHighlights : public HybridAhrenaHighlightsSpec {
public:
  HybridAhrenaHighlights() = default;

  std::optional<ArrayBuffer> tokenize(const std::string& source, double language) override;
};

} // namespace margelo::nitro::app::ahrenahighlights
