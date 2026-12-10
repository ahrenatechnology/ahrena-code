#import "AhrenaSourceTextRun.h"
#import <React/RCTFabricComponentsPlugins.h>
#import "AhrenaSourceTextRunComponentDescriptor.h"
#import <react/renderer/components/AhrenaSourceTextSpec/Props.h>
#import <react/renderer/components/T3SourceTextSpec/RCTComponentViewHelpers.h>

using namespace facebook::react;

@interface AhrenaSourceTextRun () <RCTAhrenaSourceTextRunViewProtocol>

@end

@implementation AhrenaSourceTextRun {
  NSString *_text;
}

+ (ComponentDescriptorProvider)componentDescriptorProvider {
  return concreteComponentDescriptorProvider<
      AhrenaSourceTextRunComponentDescriptor>();
}

- (instancetype)initWithFrame:(CGRect)frame {
  if (self = [super initWithFrame:frame]) {
    static const auto defaultProps =
        std::make_shared<const AhrenaSourceTextRunProps>();
    _props = defaultProps;
  }
  return self;
}

- (void)updateProps:(Props::Shared const &)props
           oldProps:(Props::Shared const &)oldProps {
  const auto &oldViewProps =
      *std::static_pointer_cast<AhrenaSourceTextRunProps const>(_props);
  const auto &newViewProps =
      *std::static_pointer_cast<AhrenaSourceTextRunProps const>(props);

  if (newViewProps.text != oldViewProps.text) {
    NSString *text = [NSString stringWithUTF8String:newViewProps.text.c_str()];
    _text = text;
  }

  [super updateProps:props oldProps:oldProps];
}

+ (BOOL)shouldBeRecycled {
  return NO;
}

Class<RCTComponentViewProtocol> AhrenaSourceTextRunCls(void) {
  return AhrenaSourceTextRun.class;
}

@end
