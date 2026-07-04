import SwiftUI

@main
struct BufoStickersApp: App {
    var body: some Scene {
        WindowGroup {
            VStack(spacing: 12) {
                Image(systemName: "message.fill")
                    .font(.system(size: 42))
                    .foregroundStyle(.green)
                Text("Bufo Stickers")
                    .font(.headline)
                Text("Open Messages to use the sticker extension.")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .padding()
        }
    }
}
