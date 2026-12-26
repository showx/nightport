#include "bindings/bindings.h"
#import <UIKit/UIKit.h>

static UIView *makePrivacyCover(CGRect frame) {
    UIView *cover = [[UIView alloc] initWithFrame:frame];
    cover.backgroundColor = [UIColor colorWithRed:10 / 255.0 green:16 / 255.0 blue:21 / 255.0 alpha:1];
    cover.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    cover.userInteractionEnabled = NO;
    cover.accessibilityViewIsModal = YES;

    UILabel *title = [UILabel new];
    title.text = @"NightPort";
    title.font = [UIFont systemFontOfSize:30 weight:UIFontWeightSemibold];
    title.textColor = [UIColor colorWithRed:147 / 255.0 green:243 / 255.0 blue:206 / 255.0 alpha:1];
    title.translatesAutoresizingMaskIntoConstraints = NO;
    [cover addSubview:title];
    [NSLayoutConstraint activateConstraints:@[
        [title.centerXAnchor constraintEqualToAnchor:cover.centerXAnchor],
        [title.centerYAnchor constraintEqualToAnchor:cover.centerYAnchor]
    ]];
    return cover;
}

static void installSnapshotProtection() {
    // Tauri owns the delegates. Track normal windows weakly, including when a
    // keyboard or document picker temporarily owns focus.
    NSNotificationCenter *center = NSNotificationCenter.defaultCenter;
    NSMapTable<UIWindow *, UIView *> *covers = [NSMapTable weakToStrongObjectsMapTable];
    [center addObserverForName:UIWindowDidBecomeVisibleNotification object:nil queue:nil
                    usingBlock:^(NSNotification *note) {
        UIWindow *window = note.object;
        if (window.windowLevel == UIWindowLevelNormal && ![covers objectForKey:window]) {
            [covers setObject:makePrivacyCover(window.bounds) forKey:window];
        }
    }];

    // Cover synchronously before UIKit takes the snapshot. Reuse the same
    // view on background entry and never change the key window or responder.
    for (NSNotificationName name in @[UIApplicationWillResignActiveNotification,
                                      UIApplicationDidEnterBackgroundNotification,
                                      UIApplicationDidBecomeActiveNotification,
                                      UISceneWillDeactivateNotification,
                                      UISceneDidEnterBackgroundNotification,
                                      UISceneDidActivateNotification]) {
        [center addObserverForName:name object:nil queue:nil usingBlock:^(NSNotification *note) {
            BOOL appActive = [name isEqualToString:UIApplicationDidBecomeActiveNotification];
            BOOL sceneActive = [name isEqualToString:UISceneDidActivateNotification];
            for (UIWindow *window in covers) {
                if ([note.object isKindOfClass:UIScene.class] && note.object != window.windowScene) {
                    continue;
                }
                if (appActive && window.windowScene.activationState == UISceneActivationStateBackground) {
                    continue;
                }
                UIView *cover = [covers objectForKey:window];
                if (appActive || sceneActive) {
                    [cover removeFromSuperview];
                } else {
                    cover.frame = window.bounds;
                    if (cover.superview) {
                        [window bringSubviewToFront:cover];
                    } else {
                        [window addSubview:cover];
                    }
                }
            }
        }];
    }
}

int main() {
    @autoreleasepool {
        installSnapshotProtection();
        ffi::start_app();
    }
    return 0;
}
