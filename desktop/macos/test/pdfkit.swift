import AppKit
import PDFKit
import CoreGraphics
import ApplicationServices

// Run on the annotated PDF saved by the Electron UI test.
let input = URL(fileURLWithPath: CommandLine.arguments[1])
let output = input.deletingLastPathComponent()
func require(_ condition: Bool, _ message: String) throws {
    if !condition { throw NSError(domain: "Reader check", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }
}
func run(_ executable: String, _ arguments: [String]) throws -> Int32 {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: executable)
    task.arguments = arguments
    try task.run()
    task.waitUntilExit()
    return task.terminationStatus
}
guard let paper = PDFDocument(url: input), let page = paper.page(at: 0) else { fatalError("Could not open the PDF") }
let owned = page.annotations.filter { $0.userName == "PairedX" }
guard let highlight = owned.first(where: { $0.type == "Highlight" }),
      let square = owned.first(where: { $0.type == "Square" }),
      let figureNote = owned.first(where: { $0.type == "Text" && $0.contents?.contains("What does this captured figure show?") == true }),
      let comment = owned.first(where: { $0.type == "Text" && $0.contents?.contains("Cross-reader sticky note") == true })
else { fatalError("Apple PDFKit did not find the highlight, screenshot rectangle and sticky note") }
try require(paper.pageCount == 16 && !square.bounds.isEmpty && !comment.bounds.isEmpty, "Missing page or markup bounds")
try require((highlight.quadrilateralPoints?.count ?? 0) >= 4, "Missing text highlight coordinates")
try require(page.selection(for: highlight.bounds)?.string?.contains("BERT") == true, "Highlight missed the selected word")
let thread = highlight.contents ?? ""
try require(thread.contains("Reader: How is this result supported") && thread.contains("PairedX AI: The result remains attached"), "Missing native comment text")
print("Apple PDFKit read the BERT highlight and both speakers, the screenshot rectangle, and the point comment.")

// A real Preview window is independent of PairedX and the PDFKit document loaded above.
try require(try run("/usr/bin/open", ["-a", "Preview", input.path]) == 0, "Could not launch Preview")
var previewWindow: CGWindowID?
for _ in 0..<60 {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    if let window = windows.first(where: {
        guard $0[kCGWindowOwnerName as String] as? String == "Preview",
              $0[kCGWindowLayer as String] as? Int == 0,
              let size = $0[kCGWindowBounds as String] as? [String: Any] else { return false }
        return (size["Width"] as? Double ?? 0) > 400 && (size["Height"] as? Double ?? 0) > 300
    }) {
        previewWindow = window[kCGWindowNumber as String] as? CGWindowID
        break
    }
    Thread.sleep(forTimeInterval: 0.25)
}
try require(previewWindow != nil, "Preview did not open a visible document window")
// The PDF stays visible on runners without Accessibility permission.
if AXIsProcessTrusted(), let preview = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.Preview").first {
    func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var result: CFTypeRef?
        return AXUIElementCopyAttributeValue(element, name as CFString, &result) == .success ? result : nil
    }
    func children(_ element: AXUIElement) -> [AXUIElement] {
        attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }
    let application = AXUIElementCreateApplication(preview.processIdentifier)
    if let bar = attribute(application, kAXMenuBarAttribute),
       let view = children(bar as! AXUIElement).first(where: { attribute($0, kAXTitleAttribute) as? String == "View" }) {
        AXUIElementPerformAction(view, kAXPressAction as CFString)
        let items = children(view).flatMap { children($0) }
        if let notes = items.first(where: { (attribute($0, kAXTitleAttribute) as? String)?.localizedCaseInsensitiveContains("Highlights") == true }) {
            AXUIElementPerformAction(notes, kAXPressAction as CFString)
        } else if let menu = children(view).first {
            AXUIElementPerformAction(menu, kAXCancelAction as CFString)
        }
    }
}
Thread.sleep(forTimeInterval: 1)
if let id = previewWindow {
    let status = try run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(id), output.appendingPathComponent("Apple Preview.png").path])
    print(status == 0 ? "Captured the Preview window." : "Preview opened; the runner did not grant screen capture.")
}

// Save a separate copy like an independent reviewer: amend an existing note, remove the
// document-level note, and add a brand-new sticky. Keep the app's original fixture untouched.
highlight.contents = "Independent reviewer changed the highlight."
figureNote.contents = "Independent reviewer changed the figure discussion."
guard let documentNote = owned.first(where: { $0.type == "Text" && $0.contents?.contains("What does the paper say on page two?") == true })
else { fatalError("Missing the document-level annotation") }
page.removeAnnotation(documentNote)
let extra = PDFAnnotation(bounds: CGRect(x: 265, y: 540, width: 20, height: 20), forType: .text, withProperties: nil)
extra.userName = "Independent reviewer"
extra.contents = "New sticky note from an independent reviewer."
page.addAnnotation(extra)
let reviewedURL = output.appendingPathComponent("Apple-reviewed.pdf")
try require(paper.write(to: reviewedURL), "Apple PDFKit did not save the review")
let reopened = PDFDocument(url: reviewedURL)?.page(at: 0)?.annotations ?? []
try require(reopened.contains { $0.contents == highlight.contents } && reopened.contains { $0.contents == extra.contents } &&
            reopened.contains { $0.contents == figureNote.contents }, "Apple's saved edits could not be read back")
print("Apple PDFKit saved and reopened an independently edited copy.")

// Check the drawing as well as the annotation dictionary. The generated fixture
// has several fragments per line and no marks on the page that opens first.
func drawsVisiblePixels(_ annotation: PDFAnnotation, on page: PDFPage) -> Bool {
    let box = page.bounds(for: .cropBox).integral
    let width = Int(box.width), height = Int(box.height)
    var pixels = [UInt8](repeating: 255, count: width * height * 4)
    let drawn = pixels.withUnsafeMutableBytes { buffer -> Bool in
        guard let context = CGContext(data: buffer.baseAddress, width: width, height: height,
            bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
        context.translateBy(x: -box.minX, y: -box.minY)
        annotation.draw(with: .cropBox, in: context)
        context.flush()
        return true
    }
    return drawn && stride(from: 0, to: pixels.count, by: 4).contains { i in
        pixels[i] < 235 || pixels[i + 1] < 235 || pixels[i + 2] < 235
    }
}
if CommandLine.arguments.count > 2 {
    let laterURL = URL(fileURLWithPath: CommandLine.arguments[2])
    guard let later = PDFDocument(url: laterURL), later.pageCount == 8,
          let first = later.page(at: 0) else { fatalError("Missing later-page fixture") }
    try require(first.annotations.isEmpty, "Opening page unexpectedly has notes")
    for (number, count) in [(5, 4), (8, 1)] {
        guard let annotated = later.page(at: number - 1) else { fatalError("Missing annotated page") }
        let marks = annotated.annotations.filter { $0.userName == "PairedX" }
        try require(marks.count == count, "Missing notes on page \(number)")
        for mark in marks {
            try require(mark.shouldDisplay && !(mark.contents ?? "").isEmpty && drawsVisiblePixels(mark, on: annotated),
                        "PDFKit could not draw or read a \(mark.type ?? "mark") on page \(number)")
        }
        if number == 5 {
            try require(marks.contains { $0.type == "Square" } &&
                        marks.contains { $0.type == "Text" && $0.contents?.contains("Figure reply") == true },
                        "Missing figure outline or sidebar note")
        } else {
            try require(marks[0].quadrilateralPoints?.count == 72 * 4 && marks[0].contents?.contains("Later reply") == true,
                        "Missing multi-line highlight or its reply")
        }
    }
    print("Apple PDFKit drew three highlights, the figure outline and its sidebar note, and read both conversations.")
}
