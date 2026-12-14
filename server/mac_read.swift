// Reads the words in a picture or a PDF on this Mac. Nothing leaves the laptop.
// Usage: mac_read <file> <image|pdf> <en|zh>
// Prints JSON: {"text": "...", "ocr": true|false}

import CoreGraphics
import Foundation
import ImageIO
import PDFKit
import Vision

let maxOcrPages = 3

func fail(_ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(1)
}

func recognize(_ image: CGImage, languages: [String]) throws -> String {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.recognitionLanguages = languages
  request.usesLanguageCorrection = true
  try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  let lines = (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }
  return lines.joined(separator: "\n")
}

func loadImage(_ url: URL) -> CGImage? {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
  let options = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                 kCGImageSourceCreateThumbnailWithTransform: true,
                 kCGImageSourceThumbnailMaxPixelSize: 4096] as CFDictionary
  return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
}

func renderPage(_ page: CGPDFPage) -> CGImage? {
  let box = page.getBoxRect(.mediaBox)
  let scale: CGFloat = 2
  let width = Int(box.width * scale), height = Int(box.height * scale)
  guard width > 0, height > 0,
        let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(),
                            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
  ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
  ctx.scaleBy(x: scale, y: scale)
  ctx.translateBy(x: -box.origin.x, y: -box.origin.y)
  ctx.drawPDFPage(page)
  return ctx.makeImage()
}

func readPdf(_ url: URL, languages: [String]) throws -> (String, Bool) {
  guard let doc = PDFDocument(url: url) else { fail("cannot open pdf") }
  let layer = (doc.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
  if !layer.isEmpty { return (layer, false) }
  guard let cgDoc = CGPDFDocument(url as CFURL) else { fail("cannot open pdf") }
  var pages: [String] = []
  let count = min(cgDoc.numberOfPages, maxOcrPages)
  if count > 0 {
    for index in 1...count {
      if let page = cgDoc.page(at: index), let image = renderPage(page) {
        pages.append(try recognize(image, languages: languages))
      }
    }
  }
  return (pages.joined(separator: "\n"), true)
}

let args = CommandLine.arguments
guard args.count == 4 else { fail("usage: mac_read <file> <image|pdf> <en|zh>") }
let url = URL(fileURLWithPath: args[1])
let languages = args[3] == "zh" ? ["zh-Hans", "en-US"] : ["en-US", "zh-Hans"]

do {
  var text = ""
  var ocr = true
  if args[2] == "pdf" {
    (text, ocr) = try readPdf(url, languages: languages)
  } else {
    guard let image = loadImage(url) else { fail("cannot open picture") }
    text = try recognize(image, languages: languages)
  }
  let out = try JSONSerialization.data(withJSONObject: ["text": text, "ocr": ocr])
  FileHandle.standardOutput.write(out)
} catch {
  fail("read failed: \(error)")
}
