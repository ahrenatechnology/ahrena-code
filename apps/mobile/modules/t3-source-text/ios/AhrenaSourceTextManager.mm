#import <React/RCTUIManager.h>
#import <React/RCTViewManager.h>

@interface AhrenaSourceTextManager : RCTViewManager
@end

@implementation AhrenaSourceTextManager

RCT_EXPORT_MODULE(AhrenaSourceText)

- (UIView *)view {
  return [[UIView alloc] init];
}

@end

@interface AhrenaSourceTextRunManager : RCTViewManager
@end

@implementation AhrenaSourceTextRunManager

RCT_EXPORT_MODULE(AhrenaSourceTextRun)

- (UIView *)view {
  return nil;
}

@end
