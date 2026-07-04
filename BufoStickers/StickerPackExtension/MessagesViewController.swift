import UIKit
import Messages

private struct StickerManifestItem: Decodable {
    let file: String
    let label: String
}

final class MessagesViewController: MSMessagesAppViewController, MSStickerBrowserViewDataSource {
    private let browser = MSStickerBrowserViewController(stickerSize: .small)
    private let emptyLabel = UILabel()
    private var stickers: [MSSticker] = []

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        loadStickers()
        installBrowser()
        installEmptyLabel()
        updateEmptyState()
    }

    private func installBrowser() {
        browser.stickerBrowserView.dataSource = self
        addChild(browser)
        browser.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(browser.view)
        NSLayoutConstraint.activate([
            browser.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            browser.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            browser.view.topAnchor.constraint(equalTo: view.topAnchor),
            browser.view.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])
        browser.stickerBrowserView.reloadData()
        browser.didMove(toParent: self)
    }

    private func installEmptyLabel() {
        emptyLabel.text = "No Bufo stickers loaded"
        emptyLabel.textColor = .secondaryLabel
        emptyLabel.textAlignment = .center
        emptyLabel.font = .preferredFont(forTextStyle: .body)
        emptyLabel.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(emptyLabel)
        NSLayoutConstraint.activate([
            emptyLabel.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 20),
            emptyLabel.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -20),
            emptyLabel.centerYAnchor.constraint(equalTo: view.centerYAnchor)
        ])
    }

    private func loadStickers() {
        if let manifestURL = Bundle.main.url(forResource: "stickers", withExtension: "json"),
           let data = try? Data(contentsOf: manifestURL),
           let items = try? JSONDecoder().decode([StickerManifestItem].self, from: data) {
            stickers = items.compactMap { item in
                guard let url = stickerURL(for: item.file) else {
                    return nil
                }

                return try? MSSticker(contentsOfFileURL: url, localizedDescription: item.label)
            }
        }

        if stickers.isEmpty,
           let urls = Bundle.main.urls(forResourcesWithExtension: "png", subdirectory: "StickerAssets") {
            stickers = urls.sorted { $0.lastPathComponent < $1.lastPathComponent }.compactMap { url in
                let label = url.deletingPathExtension().lastPathComponent.replacingOccurrences(of: "-", with: " ")
                return try? MSSticker(contentsOfFileURL: url, localizedDescription: label)
            }
        }
    }

    private func stickerURL(for file: String) -> URL? {
        Bundle.main.url(forResource: file, withExtension: nil, subdirectory: "StickerAssets")
            ?? Bundle.main.url(forResource: file, withExtension: nil)
    }

    private func updateEmptyState() {
        emptyLabel.isHidden = !stickers.isEmpty
        browser.view.isHidden = stickers.isEmpty
    }

    func numberOfStickers(in stickerBrowserView: MSStickerBrowserView) -> Int {
        stickers.count
    }

    func stickerBrowserView(_ stickerBrowserView: MSStickerBrowserView, stickerAt index: Int) -> MSSticker {
        stickers[index]
    }
}
