/* MagicMirror²
 * Module: MMM-Librus
 *
 * By Jakub Sobieraj
 * MIT Licensed.
 */

Module.register("MMM-Librus", {
	// Default module config
	defaults: {
		email: "",
		password: "",
		updateInterval: 60 * 60 * 1000, // Update every hour
		animationSpeed: 2000,
		maxSubjects: 10,
		showToday: true,
		showTomorrow: true,
		showWeek: false,
		tableClass: "small",
		colored: true,
		fade: true,
		fadePoint: 0.25,
		// Optional: Manual kindergarten student ID mapping (if API returns wrong ID)
		// Format: { "Student Name": "LID-AUTH-USER-XXXX-XXXXXXXXXXXXXXXX" }
		kindergartenStudentIds: {}
	},

	requiresVersion: "2.1.0",

	// Define required scripts
	getScripts() {
		return ["moment.js"];
	},

	// Define required styles
	getStyles() {
		return ["MMM-Librus.css", "font-awesome.css"];
	},

	// Define translations
	getTranslations() {
		return {
			en: "translations/en.json",
			pl: "translations/pl.json"
		};
	},

	// Override start method
	start() {
		Log.info(`Starting module: ${this.name}`);
		
		this.subjects = [];
		this.schedule = null;
		this.loaded = false;
		this.error = null;

		// Validate config
		if (!this.config.email || !this.config.password) {
			this.error = this.translate("NO_CREDENTIALS");
			Log.error("MMM-Librus: Email and password are required");
			return;
		}

		// Send config to node helper
		this.sendSocketNotification("LIBRUS_INIT", {
			email: this.config.email,
			password: this.config.password,
			updateInterval: this.config.updateInterval,
			kindergartenStudentIds: this.config.kindergartenStudentIds || {}
		});

		// Set locale
		moment.locale(config.language);
	},

	// Override socket notification handler
	socketNotificationReceived(notification, payload) {
		if (notification === "LIBRUS_SUBJECTS") {
			Log.info("MMM-Librus: Received subjects data");
			this.subjects = payload;
			this.loaded = true;
			this.error = null;
			this.updateDom(this.config.animationSpeed);
		} else if (notification === "LIBRUS_ERROR") {
			Log.error("MMM-Librus: Error - " + payload);
			this.error = payload;
			this.loaded = true;
			this.updateDom(this.config.animationSpeed);
		} else if (notification === "LIBRUS_LOGIN_SUCCESS") {
			Log.info("MMM-Librus: Login successful");
		}
	},

	// Override dom generator
	getDom() {
		const wrapper = document.createElement("div");
		wrapper.className = "mmm-librus-wrapper";

		// Show loading message
		if (!this.loaded) {
			wrapper.innerHTML = this.translate("LOADING");
			wrapper.className = "dimmed light small";
			return wrapper;
		}

		// Show error message
		if (this.error) {
			wrapper.innerHTML = this.translate("ERROR") + ": " + this.error;
			wrapper.className = "dimmed light small";
			return wrapper;
		}

		// subjects now contains array of {studentName, lessons}
		if (!this.subjects || this.subjects.length === 0) {
			wrapper.innerHTML = this.translate("NO_LESSONS");
			wrapper.className = "dimmed light small";
			return wrapper;
		}

		// Create container for side-by-side timetables
		const container = document.createElement("div");
		container.className = "librus-children-container";

		// Create table for each child
		this.subjects.forEach((childData, index) => {
			const childWrapper = document.createElement("div");
			childWrapper.className = "librus-child-wrapper";

			// Add student name header
			const studentHeader = document.createElement("div");
			studentHeader.className = "librus-student-name";
			studentHeader.innerHTML = childData.studentName;
			childWrapper.appendChild(studentHeader);

			// Check if child has lessons
			if (!childData.lessons || childData.lessons.length === 0) {
				const noLessons = document.createElement("div");
				noLessons.className = "dimmed light small";
				
				// Special message for kindergarten
				if (childData.isKindergarten) {
					noLessons.innerHTML = this.translate("KINDERGARTEN_NO_PLAN");
				} else if (childData.noAccess) {
					noLessons.innerHTML = this.translate("NO_API_ACCESS");
				} else {
					noLessons.innerHTML = this.translate("NO_LESSONS");
				}
				
				childWrapper.appendChild(noLessons);
				container.appendChild(childWrapper);
				return;
			}

			// Create table for this child
			const table = document.createElement("table");
			table.className = `${this.config.tableClass} librus-table`;

			// Add header
			const headerRow = document.createElement("tr");
			
			const timeHeader = document.createElement("th");
			timeHeader.innerHTML = this.translate("TIME");
			timeHeader.className = "lesson-time";
			headerRow.appendChild(timeHeader);

			const subjectHeader = document.createElement("th");
			subjectHeader.innerHTML = this.translate("SUBJECT");
			subjectHeader.className = "lesson-subject";
			headerRow.appendChild(subjectHeader);

			table.appendChild(headerRow);

			// Add lessons
			const maxLessons = this.config.maxSubjects > 0 
				? Math.min(childData.lessons.length, this.config.maxSubjects)
				: childData.lessons.length;

			for (let i = 0; i < maxLessons; i++) {
				const lesson = childData.lessons[i];
				const row = document.createElement("tr");
				
				// Add special classes for canceled/substitution
				if (lesson.isCanceled) {
					row.className = "lesson-canceled";
				} else if (lesson.isSubstitution) {
					row.className = "lesson-substitution";
				}
				
				if (this.config.fade && this.config.fadePoint < 1) {
					if (this.config.fadePoint < 0) {
						this.config.fadePoint = 0;
					}
					const startingPoint = maxLessons * this.config.fadePoint;
					if (i >= startingPoint) {
						const steps = maxLessons - startingPoint;
						row.style.opacity = 1 - (1 / steps) * (i - startingPoint);
					}
				}

				// Lesson number and time
				const timeCell = document.createElement("td");
				timeCell.className = "lesson-time";
				timeCell.innerHTML = `${lesson.lessonNo}. ${lesson.timeFrom}-${lesson.timeTo}`;
				row.appendChild(timeCell);

				// Subject name
				const subjectCell = document.createElement("td");
				subjectCell.className = "lesson-subject";
				subjectCell.innerHTML = lesson.subject || "-";
				row.appendChild(subjectCell);

				table.appendChild(row);
			}

			childWrapper.appendChild(table);
			container.appendChild(childWrapper);
		});

		wrapper.appendChild(container);
		return wrapper;
	},

	// Suspend module
	suspend() {
		this.sendSocketNotification("LIBRUS_SUSPEND");
	},

	// Resume module
	resume() {
		this.sendSocketNotification("LIBRUS_RESUME");
	}
});

