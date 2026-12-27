// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "tauri-plugin-cadence-ios-native",
    platforms: [
        .iOS(.v15),
    ],
    products: [
        .library(
            name: "tauri-plugin-cadence-ios-native",
            type: .static,
            targets: ["tauri-plugin-cadence-ios-native"]
        ),
    ],
    dependencies: [
        .package(name: "Tauri", path: "../.tauri/tauri-api"),
    ],
    targets: [
        .target(
            name: "tauri-plugin-cadence-ios-native",
            dependencies: [
                .byName(name: "Tauri"),
            ],
            path: "Sources"
        ),
    ]
)
