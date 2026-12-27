// Provides the Rust core (ison-ffi) as a native code asset for the target being built. The app
// chooses in its pubspec.yaml (paths relative to it):
//
//   hooks:
//     user_defines:
//       symlab_ison:
//         lib: path/to/a/library/you/built        # 1. used as it is
//         lib_dir: path/to/the/release/files      # 2. offline: <rust target>-<file>
//         build_from_source: true                 # 3. cargo, in a checkout of the repository
//
// With none of them, 4: the prebuilt library of this version from the GitHub release. Cargo
// never runs unless build_from_source is true. A prebuilt library (2 and 4) must match its
// SHA-256 below, or the build fails.
import 'dart:io';

import 'package:code_assets/code_assets.dart';
import 'package:crypto/crypto.dart';
import 'package:hooks/hooks.dart';

const _crate = 'ison-ffi';
const _library = 'ison_ffi';
const _version = '2.0.0';
const _releases = 'https://github.com/fahara02/symlab-ison/releases/download/ison-ffi-v$_version';

/// The SHA-256 of each release file of this version.
const _sha256 = <String, String>{
  // From the release ison-ffi-v2.0.0 (its SHA256SUMS). macOS and iOS-device files follow.
  'aarch64-apple-darwin-libison_ffi.dylib':
      '268a34bf85ef4a8f37eadb899be25060182b4eaf28d0243838aff5043036ef01',
  'aarch64-apple-ios-sim-libison_ffi.dylib':
      'e87eed15fb7e3f23d72c418cb21f7d79085f18b8c83d2e8f02080367a373ed45',
  'aarch64-linux-android-libison_ffi.so': '0d01a929a1e40c001688155a2938ea3d0d1f634088afa32e629cfa0ee9d45c42',
  'aarch64-pc-windows-msvc-ison_ffi.dll': 'ddda833e38a1c73d0cd80f3b8c05c4e844841024841d52767f01189eadeba1fc',
  'aarch64-unknown-linux-gnu-libison_ffi.so':
      'ff5b97124d90f3d4497ef68c3043d2889940a8f67d53852233c0e9af3f45f670',
  'armv7-linux-androideabi-libison_ffi.so':
      'e9cbeecef187d5207999f9a8215d407c7fbe83f8724febaffd98a9318114fe88',
  'i686-linux-android-libison_ffi.so': '812dd1658e690bc3af3c35209ce2b6fbe6afbf9d858ff7f7d65db071615c6716',
  'wasm32-unknown-unknown-ison_ffi.wasm': '06a6629e40ff4098e8cd1a63d7f716fc8662758b70bcb0b6b085248092303010',
  'x86_64-apple-darwin-libison_ffi.dylib': 'c68137e31bbba938ae202e4e32f348771bdc4187132735c16bd5f2673185de83',
  'x86_64-apple-ios-libison_ffi.dylib': '957ab4631ae912f921143049897f6192262a999defc49a17d46b31ea704149ed',
  'x86_64-linux-android-libison_ffi.so': '9734ae8d2f6eb41cc4c0ad78d3b844b10bf866c7877fb23c11dcc99d15cbcffa',
  'x86_64-pc-windows-msvc-ison_ffi.dll': '2dc06b7874595924b212983aa12ef62bf550fab14b9305a3470c801671182906',
  'x86_64-unknown-linux-gnu-libison_ffi.so':
      '18e8b521233c520305f4c25efbf1971575332c2eddbc372dcd89382b99f83516',
};

void main(List<String> args) async {
  await build(args, (input, output) async {
    if (!input.config.buildCodeAssets) return;
    final code = input.config.code;
    final file = code.targetOS.dylibFileName(_library);
    final target = _rustTarget(code);
    final released = '$target-$file';
    final destination = input.outputDirectory.resolve(file);
    final library = input.userDefines.path('lib');
    final folder = input.userDefines.path('lib_dir');
    final fromSource = input.userDefines['build_from_source'] == true;
    final workspace = input.packageRoot.resolve('../');
    if (library != null) {
      output.dependencies.add(library);
      await File.fromUri(library).copy(destination.toFilePath());
    } else if (folder != null) {
      output.dependencies.add(folder);
      await _checked(await File.fromUri(folder.resolve(released)).readAsBytes(), released, destination);
    } else if (fromSource) {
      if (!File.fromUri(workspace.resolve('crates/$_crate/Cargo.toml')).existsSync() || !await _hasCargo()) {
        throw Exception('build_from_source needs a checkout of the repository and cargo on the PATH');
      }
      await _cargoBuild(workspace, target, file, destination);
      output.dependencies.add(workspace.resolve('crates/'));
    } else {
      await _checked(await _download('$_releases/$released'), released, destination);
    }
    output.assets.code.add(CodeAsset(
      package: input.packageName,
      name: 'src/core_native.dart',
      linkMode: DynamicLoadingBundled(),
      file: destination,
    ));
  });
}

/// Writes [bytes] to [destination] only if they are the release file's pinned bytes.
Future<void> _checked(List<int> bytes, String released, Uri destination) async {
  final pinned = _sha256[released];
  if (pinned == null) {
    throw Exception('no pinned SHA-256 for $released in $_crate $_version: build from source, '
        'or set the user-define lib to a library you built');
  }
  final actual = sha256.convert(bytes).toString();
  if (actual != pinned) {
    throw Exception('$released does not match its pinned SHA-256 ($actual, not $pinned): refused');
  }
  await File.fromUri(destination).writeAsBytes(bytes);
}

String _rustTarget(CodeConfig code) {
  final arch = code.targetArchitecture;
  final cpu = switch (arch) {
    Architecture.arm64 => 'aarch64',
    Architecture.x64 => 'x86_64',
    Architecture.arm => 'armv7',
    Architecture.ia32 => 'i686',
    _ => throw UnsupportedError('$_crate has no build for $arch'),
  };
  return switch (code.targetOS) {
    OS.linux => '$cpu-unknown-linux-gnu',
    OS.windows => '$cpu-pc-windows-msvc',
    OS.macOS => '$cpu-apple-darwin',
    OS.iOS when code.iOS.targetSdk == IOSSdk.iPhoneSimulator =>
      arch == Architecture.x64 ? 'x86_64-apple-ios' : 'aarch64-apple-ios-sim',
    OS.iOS => 'aarch64-apple-ios',
    OS.android when arch == Architecture.arm => 'armv7-linux-androideabi',
    OS.android => '$cpu-linux-android',
    final os => throw UnsupportedError('$_crate has no build for $os'),
  };
}

Future<bool> _hasCargo() async {
  try {
    return (await Process.run('cargo', ['--version'])).exitCode == 0;
  } on ProcessException {
    return false;
  }
}

Future<void> _cargoBuild(Uri workspace, String target, String file, Uri destination) async {
  final result = await Process.run(
    'cargo',
    ['build', '--release', '--package', _crate, '--target', target],
    workingDirectory: workspace.toFilePath(),
  );
  if (result.exitCode != 0) {
    throw Exception('cargo build of $_crate for $target failed:\n${result.stderr}');
  }
  await File.fromUri(workspace.resolve('target/$target/release/$file')).copy(destination.toFilePath());
}

Future<List<int>> _download(String url) async {
  final client = HttpClient();
  try {
    final response = await (await client.getUrl(Uri.parse(url))).close();
    if (response.statusCode != 200) {
      throw Exception(
          'no prebuilt library at $url (${response.statusCode}); set the user-define lib or lib_dir');
    }
    final bytes = <int>[];
    await response.forEach(bytes.addAll);
    return bytes;
  } finally {
    client.close();
  }
}
