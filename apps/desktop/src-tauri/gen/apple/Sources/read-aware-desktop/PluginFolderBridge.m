// Folders the reader hands to a plugin on iOS (src/plugin_folders/ios.rs).
//
// The folder picker of the Files app gives access for as long as the app runs;
// a bookmark of the folder gives it again after a restart. A bookmark is
// resolved once per run and its access held until the reader takes the folder
// back, since the plugin may write at any time.
//
// A load-time constructor hands the entry points over, since release builds
// strip the export table a runtime symbol lookup would need (see
// StatusBarBridge.m).

#import <UIKit/UIKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#import "PresentingWindow.h"
#include <stdbool.h>
#include <string.h>

// Defined in the Rust crate; resolved when the app links libapp.a.
extern void ra_register_plugin_folder_bridge(void (*start)(uint64_t), char *(*open)(const char *),
                                             void (*close)(const char *), bool (*fetch)(const char *));
extern void ra_plugin_folder_picked(uint64_t pick, const char *name, const char *bookmark, const char *error);

/// Bookmarks (base64) whose access is held, with the folder each one opened.
static NSMutableDictionary<NSString *, NSURL *> *raOpenFolders;

static NSString *ra_bookmark(NSURL *folder, NSError **error) {
  return [[folder bookmarkDataWithOptions:NSURLBookmarkCreationMinimalBookmark
           includingResourceValuesForKeys:nil
                            relativeToURL:nil
                                    error:error] base64EncodedStringWithOptions:0];
}

@interface RAPluginFolderDelegate : NSObject <UIDocumentPickerDelegate>
@property(nonatomic) uint64_t pick;
@end

@implementation RAPluginFolderDelegate
- (void)documentPicker:(UIDocumentPickerViewController *)controller
    didPickDocumentsAtURLs:(NSArray<NSURL *> *)urls {
  NSURL *folder = urls.firstObject;
  if (folder == nil) {
    ra_plugin_folder_picked(self.pick, NULL, NULL, NULL);
    return;
  }
  // A bookmark can only be made while the folder may be read.
  BOOL scoped = [folder startAccessingSecurityScopedResource];
  NSError *error = nil;
  NSString *bookmark = ra_bookmark(folder, &error);
  if (scoped) [folder stopAccessingSecurityScopedResource];
  if (bookmark == nil) {
    ra_plugin_folder_picked(self.pick, NULL, NULL,
                            (error.localizedDescription ?: @"the folder cannot be bookmarked").UTF8String);
    return;
  }
  NSString *name = nil;
  [folder getResourceValue:&name forKey:NSURLLocalizedNameKey error:nil];
  ra_plugin_folder_picked(self.pick, (name ?: folder.lastPathComponent).UTF8String, bookmark.UTF8String, NULL);
}

- (void)documentPickerWasCancelled:(UIDocumentPickerViewController *)controller {
  ra_plugin_folder_picked(self.pick, NULL, NULL, NULL);
}
@end

static RAPluginFolderDelegate *raPluginFolderDelegate;

static void ra_plugin_folder_start(uint64_t pick) {
  dispatch_async(dispatch_get_main_queue(), ^{
    UIViewController *presenter = ra_presenting_controller();
    if (presenter == nil) {
      ra_plugin_folder_picked(pick, NULL, NULL, "no window to present from");
      return;
    }
    raPluginFolderDelegate = [RAPluginFolderDelegate new];
    raPluginFolderDelegate.pick = pick;
    UIDocumentPickerViewController *picker =
        [[UIDocumentPickerViewController alloc] initForOpeningContentTypes:@[ UTTypeFolder ] asCopy:NO];
    picker.delegate = raPluginFolderDelegate;
    picker.allowsMultipleSelection = NO;
    [presenter presentViewController:picker animated:YES completion:nil];
  });
}

// The folder's path as a `strdup` copy the Rust side frees, or NULL.
static char *ra_plugin_folder_open(const char *bookmark) {
  @autoreleasepool {
    NSString *key = [NSString stringWithUTF8String:bookmark];
    @synchronized(raOpenFolders) {
      NSURL *held = raOpenFolders[key];
      // Moved since it was opened: resolve again, the bookmark follows it.
      if (held && [held checkResourceIsReachableAndReturnError:nil]) return strdup(held.fileSystemRepresentation);
      if (held) {
        [held stopAccessingSecurityScopedResource];
        [raOpenFolders removeObjectForKey:key];
      }
      NSData *data = [[NSData alloc] initWithBase64EncodedString:key options:0];
      if (data == nil) return NULL;
      BOOL stale = NO;
      NSError *error = nil;
      NSURL *folder = [NSURL URLByResolvingBookmarkData:data
                                                options:0
                                          relativeToURL:nil
                                    bookmarkDataIsStale:&stale
                                                  error:&error];
      if (folder == nil) {
        NSLog(@"A plugin's folder could not be found: %@", error);
        return NULL;
      }
      // A folder of the app's own needs no scope, and says so by refusing one.
      [folder startAccessingSecurityScopedResource];
      raOpenFolders[key] = folder;
      return strdup(folder.fileSystemRepresentation);
    }
  }
}

static void ra_plugin_folder_close(const char *bookmark) {
  @autoreleasepool {
    NSString *key = [NSString stringWithUTF8String:bookmark];
    @synchronized(raOpenFolders) {
      [raOpenFolders[key] stopAccessingSecurityScopedResource];
      [raOpenFolders removeObjectForKey:key];
    }
  }
}

// iCloud Drive lists files it has not brought to this device. A coordinated
// read waits until the file is here.
static bool ra_plugin_folder_fetch(const char *path) {
  @autoreleasepool {
    NSURL *file = [NSURL fileURLWithFileSystemRepresentation:path isDirectory:NO relativeToURL:nil];
    [NSFileManager.defaultManager startDownloadingUbiquitousItemAtURL:file error:nil];
    __block BOOL here = NO;
    NSError *error = nil;
    [[NSFileCoordinator new] coordinateReadingItemAtURL:file
                                                options:NSFileCoordinatorReadingWithoutChanges
                                                  error:&error
                                             byAccessor:^(NSURL *url) {
                                               here = [NSFileManager.defaultManager fileExistsAtPath:url.path];
                                             }];
    if (error) NSLog(@"A file in a plugin's folder did not arrive: %@", error);
    return here;
  }
}

__attribute__((constructor)) static void ra_install_plugin_folder_bridge(void) {
  raOpenFolders = [NSMutableDictionary dictionary];
  ra_register_plugin_folder_bridge(ra_plugin_folder_start, ra_plugin_folder_open, ra_plugin_folder_close,
                                   ra_plugin_folder_fetch);
}
